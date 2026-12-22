/* =========================================
   WhatsApp Bot Dashboard — Lógica principal
   ========================================= */

// Cuando la sesión vence, el servidor responde 401 a todo. Sin esto el
// panel se quedaría fallando en silencio, así que se vuelve a la pantalla
// de entrada apenas pasa.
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

const sectorListEl = document.getElementById("sectorList");
const sectorTemplate = document.getElementById("sectorTemplate");
const groupTemplate = document.getElementById("groupTemplate");
const searchInput = document.getElementById("searchInput");
const emptyState = document.getElementById("emptyState");
const notConnectedState = document.getElementById("notConnectedState");
const visibleCount = document.getElementById("visibleCount");
const groupCount = document.getElementById("groupCount");
const focusCard = document.getElementById("focusCard");
const focusGroupName = document.getElementById("focusGroupName");
const restoreBtn = document.getElementById("restoreBtn");

const botToggleBtn = document.getElementById("botToggleBtn");
const botToggleLabel = document.getElementById("botToggleLabel");
const botStatusText = document.getElementById("botStatusText");

const logoutBtn = document.getElementById("logoutBtn");

const togglePushBtn = document.getElementById("togglePushBtn");
const pushStatus = document.getElementById("pushStatus");

const menuBtn = document.getElementById("menuBtn");
const closeDrawer = document.getElementById("closeDrawer");
const drawer = document.getElementById("drawer");
const drawerOverlay = document.getElementById("drawerOverlay");

const historyLink = document.getElementById("historyLink");
const historyOverlay = document.getElementById("historyOverlay");
const closeHistory = document.getElementById("closeHistory");
const historyList = document.getElementById("historyList");
const historyEmpty = document.getElementById("historyEmpty");
const historyCount = document.getElementById("historyCount");

const delaySelect = document.getElementById("delaySelect");
const saveDelayBtn = document.getElementById("saveDelayBtn");

const timeWindowBySectorList = document.getElementById("timeWindowBySectorList");
const antiguedadInput = document.getElementById("antiguedadInput");
const saveAntiguedadBtn = document.getElementById("saveAntiguedadBtn");
const antiguedadStatus = document.getElementById("antiguedadStatus");

const statusCard = document.getElementById("statusCard");
const esperaAutomaticaToggle = document.getElementById("esperaAutomaticaToggle");
const esperaAutomaticaLabel = document.getElementById("esperaAutomaticaLabel");
const pendingTimeCount = document.getElementById("pendingTimeCount");
const pendingTimeList = document.getElementById("pendingTimeList");
const pendingTimeToggleBtn = document.getElementById("pendingTimeToggleBtn");
const pendingTimeChevron = document.getElementById("pendingTimeChevron");

const moveGroupSelect = document.getElementById("moveGroupSelect");
const moveSectorSelect = document.getElementById("moveSectorSelect");
const moveGroupBtn = document.getElementById("moveGroupBtn");

const noRemarcarGroupSelect = document.getElementById("noRemarcarGroupSelect");
const remarcarOverrideSelect = document.getElementById("remarcarOverrideSelect");
const saveRemarcarOverrideBtn = document.getElementById("saveRemarcarOverrideBtn");

const positiveKeywordList = document.getElementById("positiveKeywordList");
const positiveKeywordInput = document.getElementById("positiveKeywordInput");
const addPositiveKeywordBtn = document.getElementById("addPositiveKeywordBtn");
const excludedKeywordList = document.getElementById("excludedKeywordList");
const excludedKeywordInput = document.getElementById("excludedKeywordInput");
const addExcludedKeywordBtn = document.getElementById("addExcludedKeywordBtn");
const specialGroupSelect = document.getElementById("specialGroupSelect");
const specialKeywordList = document.getElementById("specialKeywordList");
const specialKeywordInput = document.getElementById("specialKeywordInput");
const addSpecialKeywordBtn = document.getElementById("addSpecialKeywordBtn");

const exceptionsOverview = document.getElementById("exceptionsOverview");
const exceptionsOverviewEmpty = document.getElementById("exceptionsOverviewEmpty");
const exceptionGroupSelect = document.getElementById("exceptionGroupSelect");
const exceptionNumberInput = document.getElementById("exceptionNumberInput");
const exceptionKeywordInput = document.getElementById("exceptionKeywordInput");
const addExceptionKeywordBtn = document.getElementById("addExceptionKeywordBtn");

let groupsData = [];
// De dónde salió la lista de grupos ("whatsapp" | "guardada" | null) y cuándo
// se trajo de WhatsApp por última vez.
let gruposOrigen = null;
let gruposActualizados = null;
let focusedGroups = [];
let sectorDefs = [];
let sectorActiveMap = {};
let sectorSinRemarcarActiveMap = {};
let isConnected = false;
let isActive = true;
let lastRenderedQr = null;
let qrInstance = null;
let groupsWithExceptions = new Set();
let sectorsWithExceptions = new Set();
// "Compra de cliente" / "Recojo de cliente" (REPORTES y Hola): cuántas
// frases hay de cada una y cuántas están prendidas (ver pedidosCliente.js).
let pedidosCliente = { compra: { total: 0, activas: 0 }, recojo: { total: 0, activas: 0 } };

function tipoPedidoCliente(frase) {
  const t = String(frase || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
  if (/\bcompra de cliente\b/.test(t)) return "compra";
  if (/\brecojo de cliente\b/.test(t)) return "recojo";
  return null;
}

// Calcula qué grupos (y en qué sectores caen) tienen excepciones de número
// configuradas, para poder mostrarles el candado 🔒 en la lista.
async function fetchExceptionsForLocks() {
  try {
    const res = await fetch("/api/exceptions");
    const data = await res.json();
    const nuevosGrupos = new Set();
    const nuevosPedidos = { compra: { total: 0, activas: 0 }, recojo: { total: 0, activas: 0 } };
    Object.entries(data.exceptions || {}).forEach(([key, list]) => {
      if (!list || list.length === 0) return;
      const [groupId] = key.split("::");
      nuevosGrupos.add(groupId);
      list.forEach((e) => {
        const tipo = tipoPedidoCliente(e.phrase);
        if (!tipo) return;
        nuevosPedidos[tipo].total += 1;
        if (e.active !== false) nuevosPedidos[tipo].activas += 1;
      });
    });
    const pedidosCambiaron = JSON.stringify(nuevosPedidos) !== JSON.stringify(pedidosCliente);
    pedidosCliente = nuevosPedidos;
    const nuevosSectores = new Set(
      groupsData.filter((g) => nuevosGrupos.has(g.id)).map((g) => g.sectorId || "otros")
    );

    // Solo se redibuja la lista si los candados realmente cambiaron.
    // Antes se redibujaba SIEMPRE (cada 30s), y ese redibujo hacía que la
    // página "saltara" sola hacia arriba mientras estabas leyendo abajo.
    const sinCambios =
      nuevosGrupos.size === groupsWithExceptions.size &&
      [...nuevosGrupos].every((id) => groupsWithExceptions.has(id)) &&
      nuevosSectores.size === sectorsWithExceptions.size &&
      [...nuevosSectores].every((id) => sectorsWithExceptions.has(id));

    groupsWithExceptions = nuevosGrupos;
    sectorsWithExceptions = nuevosSectores;
    if (!sinCambios || pedidosCambiaron) renderSectors(searchInput.value);
  } catch (err) {
    console.error("No se pudo obtener las excepciones para los candados:", err);
  }
}

// ---------- Render de sectores y sus grupos ----------
function renderSectors(filtro = "") {
  // Se guarda dónde estaba el usuario para devolverlo ahí después de
  // redibujar: si no, cada redibujo lo mandaba arriba de la página.
  const scrollAntes = window.scrollY;

  sectorListEl.innerHTML = "";
  const term = filtro.trim().toLowerCase();
  let totalVisibles = 0;

  sectorDefs.forEach((sector) => {
    const gruposDelSector = groupsData.filter((g) => (g.sectorId || "otros") === sector.id);
    const gruposFiltrados = term
      ? gruposDelSector.filter((g) => g.name.toLowerCase().includes(term))
      : gruposDelSector;

    // Si hay búsqueda y este sector no tiene coincidencias, se omite
    if (term && gruposFiltrados.length === 0) return;

    totalVisibles += gruposFiltrados.length;

    const sectorNode = sectorTemplate.content.cloneNode(true);
    const nameEl = sectorNode.querySelector(".sector-name");
    const sectorLockIcon = sectorNode.querySelector(".sector-lock-icon");
    const header = sectorNode.querySelector(".sector-header");
    const badge = sectorNode.querySelector(".sector-toggle-badge");
    const sinRemarcarBadge = sectorNode.querySelector(".sector-sinremarcar-badge");
    const sectorFocusBtn = sectorNode.querySelector(".sector-focus-btn");
    const groupsContainer = sectorNode.querySelector(".sector-groups");

    nameEl.textContent = sector.label;
    if (sectorsWithExceptions.has(sector.id)) sectorLockIcon.classList.remove("hidden");
    updateSectorBadge(badge, sectorActiveMap[sector.id] !== false);
    updateSinRemarcarBadge(sinRemarcarBadge, sectorSinRemarcarActiveMap[sector.id] !== false);

    gruposFiltrados.forEach((grupo) => {
      const groupNode = groupTemplate.content.cloneNode(true);
      const rowEl = groupNode.querySelector(".group-row");
      const nameSpan = groupNode.querySelector(".group-name");
      const groupLockIcon = groupNode.querySelector(".group-lock-icon");
      const noRemarcarIcon = groupNode.querySelector(".group-noremarcar-icon");
      const activeBadge = groupNode.querySelector(".group-active-badge");
      const focusBtn = groupNode.querySelector(".focus-btn");

      nameSpan.textContent = grupo.name;
      if (groupsWithExceptions.has(grupo.id)) groupLockIcon.classList.remove("hidden");
      if (grupo.sinRemarcarEfectivo) noRemarcarIcon.classList.remove("hidden");

      const estaEnfocado = focusedGroups.includes(grupo.id);
      if (estaEnfocado) {
        rowEl.classList.add("bg-orange-50");
        focusBtn.classList.add("selected");
      }

      updateActiveBadge(activeBadge, grupo.active !== false);
      rowEl.classList.toggle("group-inactive", grupo.active === false);
      activeBadge.addEventListener("click", async (e) => {
        e.stopPropagation();
        const nuevoEstado = !(grupo.active !== false);
        try {
          await fetch(`/api/groups/${encodeURIComponent(grupo.id)}/active`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ active: nuevoEstado }),
          });
          grupo.active = nuevoEstado;
          updateActiveBadge(activeBadge, nuevoEstado);
          rowEl.classList.toggle("group-inactive", !nuevoEstado);
        } catch (err) {
          console.error("No se pudo cambiar el estado del grupo:", err);
        }
      });

      focusBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          const res = await fetch(`/api/focus/${encodeURIComponent(grupo.id)}`, { method: "POST" });
          const data = await res.json();
          focusedGroups = data.focusedGroups || [];
          updateFocusUI();
          renderSectors(searchInput.value);
        } catch (err) {
          console.error("No se pudo enfocar el grupo:", err);
        }
      });

      groupsContainer.appendChild(groupNode);
    });

    // En Sector Base: prender o apagar "Compra de cliente" y "Recojo de
    // cliente" (las frases de REPORTES y de Hola) con un toque.
    if (sector.id === "base" && !term) {
      const fila = filaPedidosCliente();
      if (fila) sectorNode.querySelector(".sector-card").insertBefore(fila, groupsContainer);
    }

    // Todos los sectores empiezan desplegados, menos "Otros" (se abre solo si hay búsqueda).
    const shouldOpen = term ? true : sector.id !== "otros";
    if (shouldOpen) groupsContainer.classList.add("open");

    header.addEventListener("click", () => {
      const isOpen = groupsContainer.classList.toggle("open");
      groupsContainer.style.maxHeight = isOpen ? groupsContainer.scrollHeight + "px" : "0px";
    });

    // Enciende/apaga el sector: los grupos siguen mostrándose "Activo",
    // pero el bot deja de responder en ellos mientras esté OFF. Este
    // interruptor solo controla a los grupos que remarcan normal.
    badge.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nuevoEstado = !(sectorActiveMap[sector.id] !== false);
      try {
        await fetch(`/api/sectors/${sector.id}/active`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: nuevoEstado }),
        });
        sectorActiveMap[sector.id] = nuevoEstado;
        updateSectorBadge(badge, nuevoEstado);
      } catch (err) {
        console.error("No se pudo cambiar el estado del sector:", err);
      }
    });

    // Segundo interruptor: independiente del de arriba, solo controla a
    // los grupos "sin remarcar" de este sector (por Comodín o por override).
    sinRemarcarBadge.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nuevoEstado = !(sectorSinRemarcarActiveMap[sector.id] !== false);
      try {
        await fetch(`/api/sectors/${sector.id}/sinremarcaractive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: nuevoEstado }),
        });
        sectorSinRemarcarActiveMap[sector.id] = nuevoEstado;
        updateSinRemarcarBadge(sinRemarcarBadge, nuevoEstado);
      } catch (err) {
        console.error("No se pudo cambiar el estado 'sin remarcar' del sector:", err);
      }
    });

    // Enfoca de una todos los grupos de este sector. Para sacar uno puntual
    // después, se usa el mismo 🎯 de ese grupo (toggle individual de siempre).
    sectorFocusBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        const res = await fetch(`/api/focus/sector/${encodeURIComponent(sector.id)}`, { method: "POST" });
        const data = await res.json();
        focusedGroups = data.focusedGroups || [];
        updateFocusUI();
        renderSectors(searchInput.value);
      } catch (err) {
        console.error("No se pudo enfocar el sector:", err);
      }
    });

    sectorListEl.appendChild(sectorNode);

    // Recién ahora el sector está insertado en la página, así que scrollHeight
    // ya da la altura real (antes de insertarlo siempre daba 0, y eso hacía
    // que a veces el sector apareciera colapsado por error al recargar).
    if (shouldOpen) groupsContainer.style.maxHeight = groupsContainer.scrollHeight + "px";
  });

  groupCount.textContent = `(${groupsData.length})`;

  if (!isConnected) {
    sectorListEl.classList.add("hidden");
    emptyState.classList.add("hidden");
    notConnectedState.classList.remove("hidden");
    visibleCount.textContent = "Sin conexión";
  } else if (term && totalVisibles === 0) {
    sectorListEl.classList.add("hidden");
    notConnectedState.classList.add("hidden");
    emptyState.classList.remove("hidden");
    visibleCount.textContent = "Sin resultados";
  } else {
    sectorListEl.classList.remove("hidden");
    notConnectedState.classList.add("hidden");
    emptyState.classList.add("hidden");
    visibleCount.textContent = term ? `Mostrando ${totalVisibles} grupo(s)` : "Mostrando todos";
  }

  // Devuelve al usuario a donde estaba antes del redibujo.
  window.scrollTo(0, scrollAntes);
}

function updateSectorBadge(badge, activo) {
  if (activo) {
    badge.textContent = "Sector ON";
    badge.classList.add("on");
    badge.classList.remove("off");
  } else {
    badge.textContent = "Sector OFF";
    badge.classList.add("off");
    badge.classList.remove("on");
  }
}

function updateSinRemarcarBadge(badge, activo) {
  if (activo) {
    badge.textContent = "🔇 ON";
    badge.classList.add("on");
    badge.classList.remove("off");
  } else {
    badge.textContent = "🔇 OFF";
    badge.classList.add("off");
    badge.classList.remove("on");
  }
}

const PEDIDOS_CLIENTE = [
  { tipo: "compra", texto: "🛒 Compra de cliente" },
  { tipo: "recojo", texto: "📦 Recojo de cliente" },
];

function filaPedidosCliente() {
  const visibles = PEDIDOS_CLIENTE.filter(({ tipo }) => pedidosCliente[tipo]?.total > 0);
  if (!visibles.length) return null;
  const caja = document.createElement("div");
  caja.className = "mt-2 pt-2 border-t border-slate-100";
  visibles.forEach(({ tipo, texto }) => {
    const estado = pedidosCliente[tipo];
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 py-1.5";
    const nombre = document.createElement("p");
    nombre.className = "text-[13px] font-semibold text-slate-700";
    nombre.textContent = texto;
    const badge = document.createElement("span");
    const pintar = (e) => {
      if (e.activas > 0 && e.activas < e.total) {
        badge.textContent = "A medias";
        badge.className = "group-active-badge badge-inactive shrink-0 cursor-pointer";
        badge.title = `${e.activas} de ${e.total} prendidas. Toca para prender todas.`;
      } else {
        updateActiveBadge(badge, e.activas > 0);
        badge.title = "";
      }
    };
    pintar(estado);
    badge.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const activo = !(estado.activas === estado.total && estado.total > 0);
      try {
        const res = await fetch("/api/pedidos-cliente", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tipo, activo }),
        });
        const data = await res.json();
        if (res.ok) {
          pedidosCliente = { compra: data.compra, recojo: data.recojo };
          Object.assign(estado, data[tipo]);
          pintar(estado);
        }
      } catch (err) {
        console.error("No se pudo cambiar la frase:", err);
      }
    });
    fila.appendChild(nombre);
    fila.appendChild(badge);
    caja.appendChild(fila);
  });
  const nota = document.createElement("p");
  nota.className = "text-[11px] text-slate-400";
  nota.textContent = "En REPORTES BOX DELIVERY y en Hola (prueba).";
  caja.appendChild(nota);
  return caja;
}

function updateActiveBadge(badge, activo) {
  if (activo) {
    badge.textContent = "Activo";
    badge.className = "group-active-badge badge-active shrink-0 cursor-pointer";
  } else {
    badge.textContent = "Inactivo";
    badge.className = "group-active-badge badge-inactive shrink-0 cursor-pointer";
  }
}

async function fetchSectors() {
  try {
    const res = await fetch("/api/sectors");
    const data = await res.json();
    sectorDefs = data.sectors || [];
    sectorActiveMap = data.sectorActive || {};
    sectorSinRemarcarActiveMap = data.sectorSinRemarcarActive || {};
  } catch (err) {
    console.error("No se pudo obtener la lista de sectores:", err);
  }
}

async function fetchGroups(force = false) {
  try {
    const res = await fetch("/api/groups");
    const data = await res.json();
    const nuevosGrupos = data.groups || [];
    const cambio = JSON.stringify(nuevosGrupos) !== JSON.stringify(groupsData);
    groupsData = nuevosGrupos;
    gruposOrigen = data.origen || null;
    gruposActualizados = data.actualizados || null;
    pintarAvisoGrupos();
    focusedGroups = data.focusedGroups || [];
    updateFocusUI();
    if (sectorDefs.length === 0) await fetchSectors();
    if (cambio || force) renderSectors(searchInput.value);
  } catch (err) {
    console.error("No se pudo obtener la lista de grupos:", err);
  }
}

// ---------- Aviso: la lista de grupos no es la de ahora ----------
// Si WhatsApp no da la lista (lo frena un rato tras varias reconexiones), el
// bot usa la última que guardó. Se avisa para que se sepa por qué, y se
// puede volver a pedir sin esperar los 10 minutos.
const avisoGrupos = document.getElementById("avisoGrupos");
const avisoGruposTexto = document.getElementById("avisoGruposTexto");

function pintarAvisoGrupos() {
  let texto = "";
  if (isConnected && gruposOrigen === "guardada") {
    const cuando = gruposActualizados
      ? new Date(gruposActualizados).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit" })
      : "antes";
    texto = `⚠️ WhatsApp no me dio la lista de grupos. Estoy usando la que guardé (${cuando}), así que igual reconozco tus grupos. Lo vuelvo a intentar solo cada 10 minutos.`;
  } else if (isConnected && !groupsData.length) {
    texto = "⚠️ WhatsApp todavía no me da la lista de grupos. Lo sigo intentando solo cada 10 minutos.";
  }
  avisoGruposTexto.textContent = texto;
  avisoGrupos.classList.toggle("hidden", !texto);
}

document.getElementById("avisoGruposReintentar").addEventListener("click", async (e) => {
  const boton = e.currentTarget;
  boton.disabled = true;
  boton.textContent = "Pidiendo la lista…";
  try {
    const res = await fetch("/api/groups/reintentar", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    await fetchGroups(true);
    if (!data.ok) avisoGruposTexto.textContent = "WhatsApp todavía no la da. Sigo intentando solo cada 10 minutos.";
  } finally {
    boton.disabled = false;
    boton.textContent = "Reintentar";
  }
});

// ---------- Búsqueda ----------
searchInput.addEventListener("input", (e) => {
  renderSectors(e.target.value);
});

// ---------- Modo enfoque ----------
function updateFocusUI() {
  if (focusedGroups.length === 0) {
    focusCard.classList.add("hidden");
    return;
  }
  focusCard.classList.remove("hidden");

  // Si todo lo enfocado es del mismo sector (completo o parcial, por si se
  // sacó algún grupo puntual), se muestra el nombre del sector en vez de
  // listar cada grupo: ya se ve en la lista cuál quedó sin enfocar.
  const sectorIdsEnfocados = new Set(
    focusedGroups.map((id) => groupsData.find((g) => g.id === id)?.sectorId || "otros")
  );
  const sectorUnico =
    sectorIdsEnfocados.size === 1 ? sectorDefs.find((s) => s.id === [...sectorIdsEnfocados][0]) : null;

  if (sectorUnico) {
    focusGroupName.textContent = `Sector ${sectorUnico.label}`;
  } else {
    const nombres = focusedGroups
      .map((id) => groupsData.find((g) => g.id === id)?.name || id)
      .join(", ");
    focusGroupName.textContent = nombres;
  }
}

// Restaura el modo enfoque: todos los grupos vuelven a depender de su
// sector y su estado individual, como antes de enfocar nada.
restoreBtn.addEventListener("click", async () => {
  try {
    await fetch("/api/focus/clear", { method: "POST" });
    focusedGroups = [];
    updateFocusUI();
    renderSectors(searchInput.value);
  } catch (err) {
    console.error("No se pudo restaurar el modo enfoque:", err);
  }
});

// ---------- Estado real del bot ----------
// La tarjeta ahora es una sola (bot + espera + conexión), así que también
// se le cambia el color de fondo: verde cuando el bot está activo, rojo
// cuando no, para saberlo de un vistazo sin leer.
function pintarStatusCard(activo) {
  statusCard.classList.toggle("bg-emerald-50", activo);
  statusCard.classList.toggle("border-emerald-100", activo);
  statusCard.classList.toggle("bg-rose-50", !activo);
  statusCard.classList.toggle("border-rose-100", !activo);
  statusCard.querySelectorAll(".border-t").forEach((sep) => {
    sep.classList.toggle("border-emerald-100", activo);
    sep.classList.toggle("border-rose-100", !activo);
  });
}

function updateBotUI() {
  if (!isConnected) {
    botStatusText.textContent = "Bot ⛔ Desconectado";
    botToggleLabel.textContent = "Activar";
    botToggleBtn.disabled = true;
    botToggleBtn.classList.remove("bg-brand-green");
    botToggleBtn.classList.add("bg-brand-red", "opacity-50");
    qrCard.classList.remove("hidden");
    pintarStatusCard(false);
  } else if (isActive) {
    botStatusText.textContent = "Bot ✅ Activo";
    botToggleLabel.textContent = "Desactivar";
    botToggleBtn.disabled = false;
    botToggleBtn.classList.remove("bg-brand-red", "opacity-50");
    botToggleBtn.classList.add("bg-brand-green");
    qrCard.classList.add("hidden");
    pintarStatusCard(true);
  } else {
    botStatusText.textContent = "Bot ⛔ Inactivo";
    botToggleLabel.textContent = "Activar";
    botToggleBtn.disabled = false;
    botToggleBtn.classList.remove("bg-brand-green", "opacity-50");
    botToggleBtn.classList.add("bg-brand-red");
    qrCard.classList.add("hidden");
    pintarStatusCard(false);
  }
}

// Activa o desactiva las respuestas automáticas SIN desconectar WhatsApp
botToggleBtn.addEventListener("click", async () => {
  if (!isConnected) return;
  const nuevoEstado = !isActive;
  botToggleBtn.disabled = true;
  try {
    const res = await fetch("/api/bot/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: nuevoEstado }),
    });
    const data = await res.json();
    isActive = Boolean(data.active);
  } catch (err) {
    console.error("No se pudo cambiar el estado del bot:", err);
  }
  updateBotUI();
});

// Desvincula WhatsApp por completo (hay que volver a escanear el QR)
logoutBtn.addEventListener("click", async (e) => {
  e.preventDefault();
  closeDrawerFn();
  const confirmado = confirm("¿Desvincular WhatsApp? Tendrás que escanear el QR de nuevo.");
  if (!confirmado) return;
  try {
    await fetch("/api/bot/logout", { method: "POST" });
  } catch (err) {
    console.error("No se pudo desvincular:", err);
  }
});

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

// ---------- Polling de estado (conexión + QR) ----------
async function pollStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    const wasConnected = isConnected;
    isConnected = Boolean(data.connected);
    isActive = Boolean(data.active);

    if (isConnected) {
      qrHint.textContent = "";
      lastRenderedQr = null;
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
      qrHint.textContent = "Esperando código QR del servidor…";
    }

    updateBotUI();

    if (isConnected && !wasConnected) {
      // Recién se conectó: carga los grupos y dibuja la lista una vez (forzado,
      // por si todavía no hay grupos y groupsData sigue vacío como antes).
      fetchGroups(true).then(() => fetchExceptionsForLocks());
    } else if (!isConnected && groupsData.length > 0) {
      // Se desconectó: limpia la lista una vez, no en cada poll.
      groupsData = [];
      renderSectors(searchInput.value);
    } else if (isConnected && (data.groupsCount !== groupsData.length || (data.gruposOrigen || null) !== gruposOrigen)) {
      // La lista cambió en el servidor (por ejemplo, WhatsApp por fin la dio
      // en un reintento): se vuelve a pedir, sin recargar la página.
      fetchGroups();
    }
    pintarAvisoGrupos();
    // Si sigue conectado sin cambios, no se vuelve a dibujar la lista entera
    // en cada poll (eso es lo que causaba el salto de scroll).
  } catch (err) {
    console.error("No se pudo consultar el estado del bot:", err);
  }
}

// ---------- Drawer (menú lateral) ----------
function openDrawer() {
  drawer.classList.add("drawer-open");
  drawerOverlay.classList.add("drawer-overlay-visible");
  refreshHistoryCount();
}

function closeDrawerFn() {
  drawer.classList.remove("drawer-open");
  drawerOverlay.classList.remove("drawer-overlay-visible");
}

menuBtn.addEventListener("click", openDrawer);
closeDrawer.addEventListener("click", closeDrawerFn);
drawerOverlay.addEventListener("click", closeDrawerFn);

// ---------- Historial ----------
function buildHighlightedText(text, matchIndex, matchLength) {
  const p = document.createElement("p");
  p.className = "text-sm text-slate-700 leading-relaxed";
  if (typeof matchIndex !== "number" || matchIndex < 0) {
    p.textContent = text;
    return p;
  }
  const before = text.slice(0, matchIndex);
  const matched = text.slice(matchIndex, matchIndex + matchLength);
  const after = text.slice(matchIndex + matchLength);
  p.appendChild(document.createTextNode(before));
  const mark = document.createElement("span");
  mark.className = "text-green-600 font-bold bg-green-50 rounded px-0.5";
  mark.textContent = matched;
  p.appendChild(mark);
  p.appendChild(document.createTextNode(after));
  return p;
}

function renderHistory(entries) {
  historyList.innerHTML = "";
  historyCount.textContent = `(${entries.length})`;
  if (entries.length === 0) {
    historyEmpty.classList.remove("hidden");
    return;
  }
  historyEmpty.classList.add("hidden");

  entries.forEach((entry) => {
    const card = document.createElement("div");
    card.className = "card bg-white";

    const header = document.createElement("div");
    header.className = "flex items-center justify-between gap-2 mb-2";

    const groupNameEl = document.createElement("span");
    groupNameEl.className = "text-xs font-bold text-slate-800 truncate";
    groupNameEl.textContent = entry.groupName;

    const timeEl = document.createElement("span");
    timeEl.className = "text-[10px] text-slate-400 shrink-0";
    timeEl.textContent = new Date(entry.time).toLocaleString("es-PE");

    header.appendChild(groupNameEl);
    header.appendChild(timeEl);
    card.appendChild(header);
    card.appendChild(buildHighlightedText(entry.text, entry.matchIndex, entry.matchLength));

    // Marcado en modo alerta: con qué espera y qué señal lo puso en alerta.
    if (entry.alerta) {
      const alertaEl = document.createElement("p");
      alertaEl.className = "text-[11px] text-amber-700 mt-1.5";
      alertaEl.textContent = `⚡ En alerta (${entry.alerta}) · respondió en ${entry.delayMs} ms`;
      card.appendChild(alertaEl);
    }

    historyList.appendChild(card);
  });
}

async function fetchHistory() {
  try {
    const res = await fetch("/api/history");
    const data = await res.json();
    renderHistory(data.history || []);
  } catch (err) {
    console.error("No se pudo obtener el historial:", err);
  }
}

historyLink.addEventListener("click", (e) => {
  e.preventDefault();
  closeDrawerFn();
  historyOverlay.classList.remove("hidden");
  historyOverlay.classList.add("flex");
  fetchHistory();
});

// Actualiza el contador "(N)" del historial apenas se abre Opciones,
// sin necesidad de entrar al historial completo.
async function refreshHistoryCount() {
  try {
    const res = await fetch("/api/history");
    const data = await res.json();
    historyCount.textContent = `(${(data.history || []).length})`;
  } catch (err) {
    console.error("No se pudo obtener el contador del historial:", err);
  }
}

closeHistory.addEventListener("click", () => {
  historyOverlay.classList.add("hidden");
  historyOverlay.classList.remove("flex");
});

// ---------- Delay de respuesta ----------
let currentDelayMs = 300;

function renderDelayOptions() {
  delaySelect.innerHTML = "";
  for (let ms = 100; ms <= 1000; ms += 100) {
    const opt = document.createElement("option");
    opt.value = ms;
    opt.textContent = `${ms} ms`;
    if (ms === currentDelayMs) opt.selected = true;
    delaySelect.appendChild(opt);
  }
}

async function fetchDelay() {
  try {
    const res = await fetch("/api/config/delay");
    const data = await res.json();
    currentDelayMs = data.delayMs;
  } catch (err) {
    console.error("No se pudo obtener el delay:", err);
  }
  renderDelayOptions();
}

saveDelayBtn.addEventListener("click", async () => {
  const ms = parseInt(delaySelect.value, 10);
  try {
    const res = await fetch("/api/config/delay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayMs: ms }),
    });
    const data = await res.json();
    currentDelayMs = data.delayMs;
    renderDelayOptions();
  } catch (err) {
    console.error("No se pudo cambiar el delay:", err);
  }
});

// ---------- Modo alerta (ver alertaPedidos.js) ----------
const alertaActivo = document.getElementById("alertaActivo");
const alertaEsperaInput = document.getElementById("alertaEsperaInput");
const alertaMinutosInput = document.getElementById("alertaMinutosInput");
const saveAlertaBtn = document.getElementById("saveAlertaBtn");
const alertaStatus = document.getElementById("alertaStatus");
const alertaActivasList = document.getElementById("alertaActivasList");
const categoryTimingPanel = document.getElementById("categoryTiming");
let alertaTimer = null;

function textoQuedan(seg) {
  const m = Math.floor(seg / 60);
  const s = String(seg % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function renderAlerta(data) {
  alertaActivo.checked = Boolean(data.activo);
  alertaEsperaInput.value = data.esperaMs;
  alertaMinutosInput.value = data.minutos;
  alertaActivasList.innerHTML = "";
  const activas = data.activas || [];
  if (!activas.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = data.activo ? "Ningún grupo ahora." : "El modo alerta está apagado.";
    alertaActivasList.appendChild(p);
    return;
  }
  activas.forEach((a) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 bg-amber-50 rounded-lg px-2.5 py-1.5 text-xs";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-700 truncate";
    nombre.textContent = a.grupo;
    const detalle = document.createElement("span");
    detalle.className = "shrink-0 text-amber-700";
    detalle.textContent = `${a.senal} · quedan ${textoQuedan(a.quedanSeg)}`;
    fila.appendChild(nombre);
    fila.appendChild(detalle);
    alertaActivasList.appendChild(fila);
  });
}

async function fetchAlerta() {
  try {
    const res = await fetch("/api/config/alerta");
    renderAlerta(await res.json());
  } catch (err) {
    console.error("No se pudo obtener el modo alerta:", err);
  }
  // Mientras esté abierta esta pantalla, la lista de alertas se refresca sola.
  clearInterval(alertaTimer);
  alertaTimer = setInterval(async () => {
    if (categoryTimingPanel.classList.contains("hidden")) {
      clearInterval(alertaTimer);
      return;
    }
    try {
      const res = await fetch("/api/config/alerta");
      const data = await res.json();
      if (document.activeElement !== alertaEsperaInput && document.activeElement !== alertaMinutosInput) {
        renderAlerta(data);
      }
    } catch {}
  }, 5000);
}

saveAlertaBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/config/alerta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activo: alertaActivo.checked,
        esperaMs: parseInt(alertaEsperaInput.value, 10),
        minutos: parseInt(alertaMinutosInput.value, 10),
      }),
    });
    const data = await res.json();
    if (res.ok) {
      renderAlerta(data);
      alertaStatus.textContent = data.activo
        ? `Guardado ✓ En alerta responde en ${data.esperaMs} ms, durante ${data.minutos} min.`
        : "Guardado ✓ Modo alerta apagado.";
      alertaStatus.className = "text-xs mt-2 text-brand-green";
    } else {
      alertaStatus.textContent = data.error || "No se pudo guardar";
      alertaStatus.className = "text-xs mt-2 text-brand-red";
    }
  } catch (err) {
    alertaStatus.textContent = "No se pudo guardar";
    alertaStatus.className = "text-xs mt-2 text-brand-red";
  }
});

// ---------- Ventana de tiempo por sector (0 a 60 minutos) ----------
let timeWindowPorSector = {};

function renderTimeWindowBySector() {
  timeWindowBySectorList.innerHTML = "";
  sectorDefs.forEach((sector) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center gap-2 bg-white rounded-xl px-3 py-2 border border-slate-200";

    const label = document.createElement("span");
    label.className = "flex-1 min-w-0 text-sm text-slate-600 truncate";
    label.textContent = sector.label;

    const input = document.createElement("input");
    input.type = "number";
    input.min = 0;
    input.max = 60;
    input.value = timeWindowPorSector[sector.id] ?? 15;
    input.className = "w-16 shrink-0 bg-slate-50 rounded-lg px-2 py-1 text-sm border border-slate-200 text-center";

    const guardar = document.createElement("button");
    guardar.textContent = "Guardar";
    guardar.className = "shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold bg-blue-500 text-white active:scale-95 transition-all";
    guardar.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/config/timewindow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sectorId: sector.id, minutes: parseInt(input.value, 10) }),
        });
        const data = await res.json();
        if (res.ok) {
          timeWindowPorSector = data.porSector;
          input.value = timeWindowPorSector[sector.id];
        } else {
          alert(data.error || "No se pudo guardar");
        }
      } catch (err) {
        console.error("No se pudo cambiar la ventana de tiempo:", err);
      }
    });

    fila.appendChild(label);
    fila.appendChild(input);
    fila.appendChild(guardar);
    timeWindowBySectorList.appendChild(fila);
  });
}

async function fetchTimeWindow() {
  try {
    const res = await fetch("/api/config/timewindow");
    const data = await res.json();
    timeWindowPorSector = data.porSector || {};
    if (data.antiguedadMaximaMin !== undefined) antiguedadInput.value = data.antiguedadMaximaMin;
  } catch (err) {
    console.error("No se pudo obtener la ventana de tiempo:", err);
  }
  renderTimeWindowBySector();
}

saveAntiguedadBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/config/antiguedad", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minutos: parseInt(antiguedadInput.value, 10) }),
    });
    const data = await res.json();
    if (res.ok) {
      antiguedadInput.value = data.antiguedadMaximaMin;
      antiguedadStatus.textContent = `Guardado ✓ Se descartan los mensajes de más de ${data.antiguedadMaximaMin} min.`;
      antiguedadStatus.className = "text-xs mt-2 text-brand-green";
    } else {
      antiguedadStatus.textContent = data.error || "No se pudo guardar";
      antiguedadStatus.className = "text-xs mt-2 text-brand-red";
    }
  } catch (err) {
    antiguedadStatus.textContent = "No se pudo guardar";
    antiguedadStatus.className = "text-xs mt-2 text-brand-red";
  }
  setTimeout(() => {
    antiguedadStatus.textContent = "";
  }, 3000);
});

// ---------- Ventana propia de un local (le gana a la del sector) ----------
const groupTimeWindowList = document.getElementById("groupTimeWindowList");
const groupTimeWindowSelect = document.getElementById("groupTimeWindowSelect");
const groupTimeWindowInput = document.getElementById("groupTimeWindowInput");
const addGroupTimeWindowBtn = document.getElementById("addGroupTimeWindowBtn");
const groupTimeWindowStatus = document.getElementById("groupTimeWindowStatus");

function renderGroupTimeWindows(grupos) {
  groupTimeWindowList.innerHTML = "";
  if (!grupos.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Ningún local con ventana propia. Todos usan la de su sector.";
    groupTimeWindowList.appendChild(p);
    return;
  }
  grupos.forEach((g) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center gap-2 rounded-lg px-3 py-2 text-sm bg-teal-50 text-teal-800";

    const nombre = document.createElement("span");
    nombre.className = "flex-1 min-w-0 truncate";
    nombre.textContent = g.name;

    const min = document.createElement("span");
    min.className = "shrink-0 font-bold";
    min.textContent = `${g.minutos} min`;

    const quitar = document.createElement("button");
    quitar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    quitar.className = "shrink-0 opacity-60 hover:opacity-100";
    quitar.title = "Volver a la ventana de su sector";
    quitar.addEventListener("click", async () => {
      const res = await fetch("/api/config/timewindow/groups/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: g.name }),
      });
      const data = await res.json();
      if (res.ok) renderGroupTimeWindows(data.grupos || []);
    });

    fila.appendChild(nombre);
    fila.appendChild(min);
    fila.appendChild(quitar);
    groupTimeWindowList.appendChild(fila);
  });
}

async function fetchGroupTimeWindows() {
  try {
    const res = await fetch("/api/config/timewindow/groups");
    const data = await res.json();
    renderGroupTimeWindows(data.grupos || []);
  } catch (err) {
    console.error("No se pudo cargar las ventanas por grupo:", err);
  }
}

function poblarGroupTimeWindowSelect() {
  const seleccionActual = groupTimeWindowSelect.value;
  groupTimeWindowSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.name;
    opt.textContent = g.name;
    groupTimeWindowSelect.appendChild(opt);
  });
  if (seleccionActual) groupTimeWindowSelect.value = seleccionActual;
}

addGroupTimeWindowBtn.addEventListener("click", async () => {
  const name = groupTimeWindowSelect.value;
  const minutos = parseInt(groupTimeWindowInput.value, 10);
  if (!name) {
    groupTimeWindowStatus.textContent = "Elige el grupo primero.";
    groupTimeWindowStatus.className = "text-xs mt-2 text-brand-red";
    return;
  }
  try {
    const res = await fetch("/api/config/timewindow/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, minutos }),
    });
    const data = await res.json();
    if (res.ok) {
      renderGroupTimeWindows(data.grupos || []);
      groupTimeWindowStatus.textContent = `Guardado ✓ ${name} ahora usa ${minutos} min.`;
      groupTimeWindowStatus.className = "text-xs mt-2 text-brand-green";
      groupTimeWindowSelect.value = "";
      groupTimeWindowInput.value = "";
    } else {
      groupTimeWindowStatus.textContent = data.error || "No se pudo guardar";
      groupTimeWindowStatus.className = "text-xs mt-2 text-brand-red";
    }
  } catch (err) {
    groupTimeWindowStatus.textContent = "No se pudo guardar";
    groupTimeWindowStatus.className = "text-xs mt-2 text-brand-red";
  }
  setTimeout(() => {
    groupTimeWindowStatus.textContent = "";
  }, 4000);
});

// ---------- Espera automática + pedidos en espera (tarjeta principal) ----------
let esperaAutomaticaActiva = true;

function updateEsperaAutomaticaUI() {
  if (esperaAutomaticaActiva) {
    esperaAutomaticaLabel.textContent = "Activada";
    esperaAutomaticaToggle.classList.remove("bg-slate-300");
    esperaAutomaticaToggle.classList.add("bg-brand-green");
  } else {
    esperaAutomaticaLabel.textContent = "Desactivada";
    esperaAutomaticaToggle.classList.remove("bg-brand-green");
    esperaAutomaticaToggle.classList.add("bg-slate-300");
  }
}

async function fetchEsperaAutomatica() {
  try {
    const res = await fetch("/api/config/timewindow");
    const data = await res.json();
    esperaAutomaticaActiva = Boolean(data.esperaAutomaticaActiva);
  } catch (err) {
    console.error("No se pudo obtener el estado de espera automática:", err);
  }
  updateEsperaAutomaticaUI();
}

esperaAutomaticaToggle.addEventListener("click", async () => {
  const nuevoEstado = !esperaAutomaticaActiva;
  try {
    const res = await fetch("/api/config/espera-automatica", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: nuevoEstado }),
    });
    const data = await res.json();
    esperaAutomaticaActiva = Boolean(data.active);
  } catch (err) {
    console.error("No se pudo cambiar la espera automática:", err);
  }
  updateEsperaAutomaticaUI();
});

// La lista de pedidos en espera arranca plegada (la tarjeta es compacta a
// propósito): se despliega tocando "⏳ Espera automática".
let pendingTimeAbierto = false;

function aplicarVisibilidadPendientes(hayPendientes) {
  pendingTimeChevron.classList.toggle("hidden", !hayPendientes);
  pendingTimeChevron.classList.toggle("fa-chevron-up", pendingTimeAbierto);
  pendingTimeChevron.classList.toggle("fa-chevron-down", !pendingTimeAbierto);
  pendingTimeList.classList.toggle("hidden", !hayPendientes || !pendingTimeAbierto);
}

pendingTimeToggleBtn.addEventListener("click", () => {
  pendingTimeAbierto = !pendingTimeAbierto;
  aplicarVisibilidadPendientes(pendingTimeList.children.length > 0);
});

function renderPendingTimeMatches(pendientes) {
  pendingTimeCount.textContent = pendientes.length;
  // Resalta el contador solo cuando hay algo esperando, para que se note
  // sin ocupar más espacio.
  pendingTimeCount.className = `shrink-0 text-xs font-bold ${
    pendientes.length > 0 ? "text-brand-orange" : "text-slate-400"
  }`;
  pendingTimeList.innerHTML = "";
  if (pendientes.length === 0) {
    pendingTimeAbierto = false;
    aplicarVisibilidadPendientes(false);
    return;
  }

  const hhmm = (ms) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  // Se ordenan por cuál SALE primero (no por cuál se marca primero): es lo
  // que sirve para ver qué se viene encima.
  const ordenados = pendientes
    .slice()
    .sort((a, b) => (a.horaPedidoMs || a.targetFireMs) - (b.horaPedidoMs || b.targetFireMs));

  ordenados.forEach((p) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center gap-2 text-xs";

    // El nombre del grupo se recorta si no entra; las horas NO, que son el
    // dato que importa.
    const texto = document.createElement("span");
    texto.className = "flex-1 min-w-0 truncate text-slate-500";
    texto.textContent = p.groupName;

    const horas = document.createElement("span");
    horas.className = "shrink-0 text-slate-500";
    if (p.horaPedidoMs) {
      // "sale 18:00 · marco 17:45": a qué hora es el pedido, y a qué hora
      // lo va a marcar el bot.
      horas.innerHTML =
        `sale <b class="text-slate-700">${hhmm(p.horaPedidoMs)}</b>` +
        ` · marco <b class="text-slate-700">${hhmm(p.targetFireMs)}</b>`;
    } else {
      // Pedidos que quedaron en cola antes de este cambio: solo se sabe
      // cuándo se marcan.
      horas.innerHTML = `marco <b class="text-slate-700">${hhmm(p.targetFireMs)}</b>`;
    }

    // Marcar a mano, sin esperar la hora: es lo que hace útil tener la
    // espera automática apagada (se ve lo que viene y se decide uno por uno).
    const marcar = document.createElement("button");
    marcar.textContent = "Marcar";
    marcar.className =
      "shrink-0 rounded-lg px-2 py-1 text-[11px] font-bold bg-brand-green text-white active:scale-95 transition-all";
    marcar.addEventListener("click", async () => {
      marcar.disabled = true;
      marcar.textContent = "...";
      try {
        const res = await fetch(`/api/pending-time-matches/${p.id}/marcar`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) alert(data.error || "No se pudo marcar");
      } catch (err) {
        alert("No se pudo marcar");
      }
      fetchPendingTimeMatches();
    });

    const quitar = document.createElement("button");
    quitar.innerHTML = '<i class="fa-solid fa-xmark"></i>';
    quitar.title = "Quitar (el local canceló, o no quiero marcarlo)";
    quitar.className = "shrink-0 px-1 text-brand-red";
    quitar.addEventListener("click", async () => {
      await fetch(`/api/pending-time-matches/${p.id}/cancel`, { method: "POST" });
      fetchPendingTimeMatches();
    });

    fila.appendChild(texto);
    fila.appendChild(horas);
    fila.appendChild(marcar);
    fila.appendChild(quitar);
    pendingTimeList.appendChild(fila);
  });

  aplicarVisibilidadPendientes(true);
}

async function fetchPendingTimeMatches() {
  try {
    const res = await fetch("/api/pending-time-matches");
    const data = await res.json();
    renderPendingTimeMatches(data.pendientes || []);
  } catch (err) {
    console.error("No se pudo obtener los pedidos en espera:", err);
  }
}

// ---------- Palabras clave ----------
let keywordsData = { positive: [], excluded: [], specialByGroup: {} };

function renderKeywordChips(container, items, colorClasses, onRemove) {
  container.innerHTML = "";
  if (items.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Sin keywords extras.";
    container.appendChild(p);
    return;
  }
  items.forEach((phrase) => {
    const chip = document.createElement("div");
    chip.className = `flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${colorClasses}`;
    const label = document.createElement("span");
    label.className = "truncate";
    label.textContent = phrase;
    const removeBtn = document.createElement("button");
    removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    removeBtn.className = "shrink-0 opacity-60 hover:opacity-100";
    removeBtn.addEventListener("click", () => onRemove(phrase));
    chip.appendChild(label);
    chip.appendChild(removeBtn);
    container.appendChild(chip);
  });
}

function renderPositiveKeywords() {
  renderKeywordChips(positiveKeywordList, keywordsData.positive, "bg-green-50 text-green-700", async (phrase) => {
    await fetch("/api/keywords/positive/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    await fetchKeywords();
  });
}

function renderExcludedKeywords() {
  renderKeywordChips(excludedKeywordList, keywordsData.excluded, "bg-red-50 text-red-700", async (phrase) => {
    await fetch("/api/keywords/excluded/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    await fetchKeywords();
  });

  // Las de fábrica que se apagaron desde "Probar una frase".
  const apagadas = keywordsData.baseExcludedOff || [];
  if (!apagadas.length) return;
  const titulo = document.createElement("p");
  titulo.className = "text-xs font-semibold text-slate-500 mt-3";
  titulo.textContent = "De fábrica, desactivadas (ya no frenan):";
  excludedKeywordList.appendChild(titulo);
  apagadas.forEach((phrase) => {
    const chip = document.createElement("div");
    chip.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm bg-slate-100 text-slate-500";
    const label = document.createElement("span");
    label.className = "truncate line-through";
    label.textContent = phrase;
    const volver = document.createElement("button");
    volver.className = "shrink-0 text-xs font-semibold text-brand-red";
    volver.textContent = "Volver a excluir";
    volver.addEventListener("click", async () => {
      await fetch("/api/keywords/excluded/reactivar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase }),
      });
      await fetchKeywords();
    });
    chip.appendChild(label);
    chip.appendChild(volver);
    excludedKeywordList.appendChild(chip);
  });
}

// Keywords especiales agregadas desde el panel (no depende de qué grupo esté
// elegido en el dropdown). Se guarda en localStorage para que sobreviva un
// refresco de página — la keyword en sí ya vive en el servidor de todas
// formas, esto es solo para que la sigas viendo acá sin tener que buscarla.
const RECENT_SPECIAL_KEY = "recentSpecialAdds";

function loadRecentSpecialAdds() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_SPECIAL_KEY) || "[]");
  } catch (err) {
    return [];
  }
}

function saveRecentSpecialAdds() {
  localStorage.setItem(RECENT_SPECIAL_KEY, JSON.stringify(recentSpecialAdds));
}

let recentSpecialAdds = loadRecentSpecialAdds();

function renderSpecialKeywords() {
  specialKeywordList.innerHTML = "";

  if (recentSpecialAdds.length === 0) return;

  recentSpecialAdds.forEach(({ groupId, groupName, phrase }) => {
    const wrapper = document.createElement("div");
    wrapper.className = "mb-2";

    const label = document.createElement("p");
    label.className = "text-[10px] text-slate-400 mb-1 truncate";
    label.textContent = `Grupo: ${groupName}`;
    wrapper.appendChild(label);

    const chip = document.createElement("div");
    chip.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm bg-orange-50 text-orange-700";

    const text = document.createElement("span");
    text.className = "truncate";
    text.textContent = phrase;

    const removeBtn = document.createElement("button");
    removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    removeBtn.className = "shrink-0 opacity-60 hover:opacity-100";
    removeBtn.addEventListener("click", async () => {
      await fetch(`/api/keywords/special/${encodeURIComponent(groupId)}/remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase }),
      });
      recentSpecialAdds = recentSpecialAdds.filter((it) => !(it.groupId === groupId && it.phrase === phrase));
      saveRecentSpecialAdds();
      renderSpecialKeywords();
    });

    chip.appendChild(text);
    chip.appendChild(removeBtn);
    wrapper.appendChild(chip);
    specialKeywordList.appendChild(wrapper);
  });
}

function populateSpecialGroupSelect() {
  const seleccionActual = specialGroupSelect.value;
  specialGroupSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = g.name;
    specialGroupSelect.appendChild(opt);
  });
  if (seleccionActual) specialGroupSelect.value = seleccionActual;
}

async function fetchKeywords() {
  try {
    const res = await fetch("/api/keywords");
    keywordsData = await res.json();
  } catch (err) {
    console.error("No se pudo obtener las keywords:", err);
  }
  renderPositiveKeywords();
  renderExcludedKeywords();
  populateSpecialGroupSelect();
  // La lista de especiales (recentSpecialAdds) no se toca acá: no depende
  // de esta actualización ni de qué grupo esté elegido en el dropdown.
}

addPositiveKeywordBtn.addEventListener("click", async () => {
  const phrase = positiveKeywordInput.value.trim();
  if (!phrase) return;
  try {
    await fetch("/api/keywords/positive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    positiveKeywordInput.value = "";
    await fetchKeywords();
  } catch (err) {
    console.error("No se pudo agregar la keyword:", err);
  }
});

addExcludedKeywordBtn.addEventListener("click", async () => {
  const phrase = excludedKeywordInput.value.trim();
  if (!phrase) return;
  try {
    await fetch("/api/keywords/excluded", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    excludedKeywordInput.value = "";
    await fetchKeywords();
  } catch (err) {
    console.error("No se pudo agregar la keyword excluida:", err);
  }
});

// Cambiar de grupo en el dropdown ya NO afecta la lista de keywords
// especiales agregadas (queda fija hasta que cierres el panel o la borres).

addSpecialKeywordBtn.addEventListener("click", async () => {
  const groupId = specialGroupSelect.value;
  const groupName = specialGroupSelect.options[specialGroupSelect.selectedIndex]?.textContent || groupId;
  const phrase = specialKeywordInput.value.trim();
  if (!groupId) {
    alert("Primero elige un grupo.");
    return;
  }
  if (!phrase) return;
  // En un grupo de "solo autorizados" (como REPORTES) las keywords del grupo
  // no sirven: solo cuentan las frases de sus números autorizados.
  if (await redirigirAFraseDeNumero(groupId, groupName, phrase)) {
    specialKeywordInput.value = "";
    return;
  }
  try {
    await fetch(`/api/keywords/special/${encodeURIComponent(groupId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    specialKeywordInput.value = "";
    if (!recentSpecialAdds.some((it) => it.groupId === groupId && it.phrase === phrase)) {
      recentSpecialAdds.push({ groupId, groupName, phrase });
      saveRecentSpecialAdds();
    }
    renderSpecialKeywords();
    await fetchKeywords();
  } catch (err) {
    console.error("No se pudo agregar la keyword especial:", err);
  }
});

// ---------- Frases por sector (excepciones número+grupo+frase) ----------
function populateExceptionGroupSelect() {
  const seleccionActual = exceptionGroupSelect.value;
  exceptionGroupSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = g.name;
    exceptionGroupSelect.appendChild(opt);
  });
  if (seleccionActual) exceptionGroupSelect.value = seleccionActual;
}

// ---------- Números ignorados (editable desde el panel) ----------
const excludedNumberInput = document.getElementById("excludedNumberInput");
const addExcludedNumberBtn = document.getElementById("addExcludedNumberBtn");
const excludedNumberList = document.getElementById("excludedNumberList");
const excludedNumberCount = document.getElementById("excludedNumberCount");
const excludedNumberStatus = document.getElementById("excludedNumberStatus");

// Muestra "930 475 931" en vez de "930475931" (más fácil de leer y de
// comparar contra el número que te llegó por WhatsApp).
function formatearNumero(n) {
  const d = String(n).replace(/\D/g, "");
  if (d.length === 9) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  if (d.length === 11 && d.startsWith("51")) {
    const local = d.slice(2);
    return `+51 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }
  return d;
}

function mostrarEstadoNumero(texto, esError) {
  excludedNumberStatus.textContent = texto;
  excludedNumberStatus.className = `text-xs mb-2 ${esError ? "text-brand-red" : "text-brand-green"}`;
  setTimeout(() => {
    excludedNumberStatus.textContent = "";
  }, 3000);
}

function renderExcludedNumbers(numeros) {
  excludedNumberList.innerHTML = "";
  excludedNumberCount.textContent = numeros.length;

  numeros.forEach((n) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm bg-rose-50 text-rose-700";

    const label = document.createElement("span");
    label.className = "truncate font-mono";
    label.textContent = formatearNumero(n);

    const quitar = document.createElement("button");
    quitar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    quitar.className = "shrink-0 opacity-60 hover:opacity-100";
    quitar.title = "Quitar de la lista";
    quitar.addEventListener("click", async () => {
      if (!confirm(`¿Quitar ${formatearNumero(n)} de los ignorados? El bot volverá a responderle.`)) return;
      const res = await fetch("/api/excluded-numbers/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numero: n }),
      });
      const data = await res.json();
      if (res.ok) {
        renderExcludedNumbers(data.numeros);
        mostrarEstadoNumero("Número quitado ✓", false);
      } else {
        mostrarEstadoNumero(data.error || "No se pudo quitar", true);
      }
    });

    fila.appendChild(label);
    fila.appendChild(quitar);
    excludedNumberList.appendChild(fila);
  });
}

async function fetchExcludedNumbers() {
  try {
    const res = await fetch("/api/excluded-numbers");
    const data = await res.json();
    renderExcludedNumbers(data.numeros || []);
  } catch (err) {
    console.error("No se pudo cargar los números ignorados:", err);
  }
}

addExcludedNumberBtn.addEventListener("click", async () => {
  const numero = excludedNumberInput.value.trim();
  if (!numero) return;
  const res = await fetch("/api/excluded-numbers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ numero }),
  });
  const data = await res.json();
  if (res.ok) {
    excludedNumberInput.value = "";
    renderExcludedNumbers(data.numeros);
    mostrarEstadoNumero("Número agregado ✓ El bot ya no le responde.", false);
  } else {
    mostrarEstadoNumero(data.error || "No se pudo agregar", true);
  }
});

excludedNumberInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addExcludedNumberBtn.click();
});

async function fetchExceptionsOverview() {
  try {
    const [groupsRes, sectorsRes, exceptionsRes] = await Promise.all([
      fetch("/api/groups").then((r) => r.json()),
      fetch("/api/sectors").then((r) => r.json()),
      fetch("/api/exceptions").then((r) => r.json()),
    ]);
    renderExceptionsOverview(groupsRes.groups, sectorsRes.sectors, exceptionsRes.exceptions);
    fetchExceptionsForLocks();
  } catch (err) {
    console.error("No se pudo obtener las excepciones:", err);
  }
}

function renderExceptionsOverview(groups, sectorDefsList, exceptionsMap) {
  exceptionsOverview.innerHTML = "";

  const groupsById = {};
  groups.forEach((g) => {
    groupsById[g.id] = g;
  });

  // sectorId -> groupId -> { groupName, entries: [{ number, phrase, active }] }
  const bySector = {};
  Object.entries(exceptionsMap).forEach(([key, list]) => {
    if (!list || list.length === 0) return;
    const [groupId, number] = key.split("::");
    const group = groupsById[groupId];
    const sectorId = group ? group.sectorId || "otros" : "otros";
    const groupName = group ? group.name : groupId;
    if (!bySector[sectorId]) bySector[sectorId] = {};
    if (!bySector[sectorId][groupId]) bySector[sectorId][groupId] = { groupName, entries: [] };
    list.forEach((item) => bySector[sectorId][groupId].entries.push({ number, ...item }));
  });

  const sectoresConDatos = sectorDefsList.filter((s) => bySector[s.id]);

  if (sectoresConDatos.length === 0) {
    exceptionsOverviewEmpty.classList.remove("hidden");
    return;
  }
  exceptionsOverviewEmpty.classList.add("hidden");

  sectoresConDatos.forEach((sector) => {
    const sectionEl = document.createElement("div");

    const titleEl = document.createElement("p");
    titleEl.className = "text-xs font-bold text-slate-800 mb-2";
    titleEl.innerHTML = `<i class="fa-solid fa-lock text-rose-500"></i> Frases ${sector.label}`;
    sectionEl.appendChild(titleEl);

    Object.entries(bySector[sector.id]).forEach(([groupId, { groupName, entries }]) => {
      const groupCard = document.createElement("div");
      groupCard.className = "card bg-white mb-2";

      const groupTitle = document.createElement("p");
      groupTitle.className = "text-xs font-bold text-slate-700 mb-2";
      groupTitle.innerHTML = `<i class="fa-solid fa-lock text-slate-400"></i> ${groupName}`;
      groupCard.appendChild(groupTitle);

      entries.forEach(({ number, phrase, active }) => {
        const row = document.createElement("div");
        row.className = "flex items-center justify-between gap-2 py-1.5";

        const label = document.createElement("span");
        label.className = "text-sm text-slate-600 whitespace-pre-line flex-1 min-w-0";
        label.textContent = phrase;
        const numLabel = document.createElement("span");
        numLabel.className = "block text-[10px] text-slate-400";
        numLabel.textContent = `📱 ${formatearNumero(number)}`;
        label.appendChild(numLabel);

        const borrarBtn = document.createElement("button");
        borrarBtn.textContent = "🗑️";
        borrarBtn.title = "Borrar esta frase";
        borrarBtn.className = "shrink-0 text-sm px-2 py-1 rounded-full hover:bg-slate-100";
        borrarBtn.addEventListener("click", async () => {
          if (!confirm(`¿Borrar la frase "${phrase}" de ${formatearNumero(number)}?`)) return;
          await borrarFraseNumero(groupId, number, phrase);
          fetchExceptionsOverview();
          fetchAutorizados();
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.textContent = active ? "ON" : "OFF";
        toggleBtn.className = `shrink-0 text-[10px] font-bold px-3 py-1 rounded-full ${
          active ? "bg-brand-green text-white" : "bg-slate-300 text-slate-600"
        }`;
        toggleBtn.addEventListener("click", async () => {
          await fetch(`/api/exceptions/${encodeURIComponent(groupId)}/${encodeURIComponent(number)}/toggle`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phrase, active: !active }),
          });
          fetchExceptionsOverview();
        });

        row.appendChild(label);
        row.appendChild(toggleBtn);
        row.appendChild(borrarBtn);
        groupCard.appendChild(row);
      });

      sectionEl.appendChild(groupCard);
    });

    exceptionsOverview.appendChild(sectionEl);
  });
}

addExceptionKeywordBtn.addEventListener("click", async () => {
  const groupId = exceptionGroupSelect.value;
  const number = exceptionNumberInput.value.trim();
  const phrase = exceptionKeywordInput.value.trim();
  if (!groupId) {
    alert("Primero elige un grupo.");
    return;
  }
  if (!number) {
    alert("Escribe el número.");
    return;
  }
  if (!phrase) return;
  const r = await agregarFraseNumero(groupId, number, phrase);
  if (!r.ok) {
    alert(r.error);
    return;
  }
  alert(`✅ Frase agregada para ${formatearNumero(number)}.`);
  exceptionNumberInput.value = "";
  exceptionKeywordInput.value = "";
  await fetchExceptionsOverview();
  fetchAutorizados();
});

// ---------- Cotizaciones de delivery (zona no mapeada) ----------
const quoteGroupList = document.getElementById("quoteGroupList");
const quoteGroupSelect = document.getElementById("quoteGroupSelect");
const addQuoteGroupBtn = document.getElementById("addQuoteGroupBtn");
const quoteAnyoneCheck = document.getElementById("quoteAnyoneCheck");
const quoteNumbersBlock = document.getElementById("quoteNumbersBlock");
const quoteNumberList = document.getElementById("quoteNumberList");
const quoteNumberInput = document.getElementById("quoteNumberInput");
const addQuoteNumberBtn = document.getElementById("addQuoteNumberBtn");
const quoteMessageInput = document.getElementById("quoteMessageInput");
const saveQuoteMessageBtn = document.getElementById("saveQuoteMessageBtn");
const quoteConfigStatus = document.getElementById("quoteConfigStatus");

let quoteConfigData = { groupNames: [], anyoneCanQuote: false, authorizedNumbers: [], message: "" };

function mostrarEstadoCotizacion(texto, esError) {
  quoteConfigStatus.textContent = texto;
  quoteConfigStatus.className = `text-xs mt-2 ${esError ? "text-brand-red" : "text-brand-green"}`;
  setTimeout(() => {
    quoteConfigStatus.textContent = "";
  }, 3000);
}

function renderQuoteConfig() {
  // Grupos configurados. Se avisa si un grupo guardado ya no existe en
  // WhatsApp (nombre cambiado o el bot salió), porque si no la cotización
  // se mandaría a la nada sin que se note.
  quoteGroupList.innerHTML = "";
  if (quoteConfigData.groupNames.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-brand-red";
    p.textContent = "⚠ Sin grupos: las cotizaciones no se van a enviar a ninguna parte.";
    quoteGroupList.appendChild(p);
  } else {
    quoteConfigData.groupNames.forEach((name) => {
      const existe = groupsData.some((g) => g.name.trim().toUpperCase() === name.trim().toUpperCase());
      const chip = document.createElement("div");
      chip.className = `flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${
        existe ? "bg-teal-50 text-teal-700" : "bg-amber-50 text-amber-700"
      }`;
      const label = document.createElement("span");
      label.className = "truncate";
      label.textContent = existe ? name : `${name} (no encontrado)`;
      const removeBtn = document.createElement("button");
      removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
      removeBtn.className = "shrink-0 opacity-60 hover:opacity-100";
      removeBtn.addEventListener("click", async () => {
        await fetch("/api/quote-config/groups/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        await fetchQuoteConfig();
        mostrarEstadoCotizacion("Grupo quitado ✓", false);
      });
      chip.appendChild(label);
      chip.appendChild(removeBtn);
      quoteGroupList.appendChild(chip);
    });
  }

  // Dropdown para agregar: solo los grupos que todavía no están puestos.
  const seleccionActual = quoteGroupSelect.value;
  quoteGroupSelect.innerHTML = '<option value="">— Agregar un grupo —</option>';
  groupsData
    .filter((g) => !quoteConfigData.groupNames.some((n) => n.trim().toUpperCase() === g.name.trim().toUpperCase()))
    .forEach((g) => {
      const opt = document.createElement("option");
      opt.value = g.name;
      opt.textContent = g.name;
      quoteGroupSelect.appendChild(opt);
    });
  if (seleccionActual) quoteGroupSelect.value = seleccionActual;

  // Quién puede cotizar
  quoteAnyoneCheck.checked = quoteConfigData.anyoneCanQuote;
  quoteNumbersBlock.classList.toggle("hidden", quoteConfigData.anyoneCanQuote);

  quoteNumberList.innerHTML = "";
  if (quoteConfigData.authorizedNumbers.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-brand-red";
    p.textContent = "⚠ Sin números: nadie va a poder responder la tarifa.";
    quoteNumberList.appendChild(p);
  } else {
    quoteConfigData.authorizedNumbers.forEach((number) => {
      const chip = document.createElement("div");
      chip.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm bg-slate-100 text-slate-700";
      const label = document.createElement("span");
      label.className = "truncate";
      label.textContent = number;
      const removeBtn = document.createElement("button");
      removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
      removeBtn.className = "shrink-0 opacity-60 hover:opacity-100";
      removeBtn.addEventListener("click", async () => {
        await fetch("/api/quote-config/numbers/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ number }),
        });
        await fetchQuoteConfig();
        mostrarEstadoCotizacion("Número quitado ✓", false);
      });
      chip.appendChild(label);
      chip.appendChild(removeBtn);
      quoteNumberList.appendChild(chip);
    });
  }

  // El textarea no se pisa mientras lo estás editando.
  if (document.activeElement !== quoteMessageInput) {
    quoteMessageInput.value = quoteConfigData.message;
  }
}

async function fetchQuoteConfig() {
  try {
    const res = await fetch("/api/quote-config");
    quoteConfigData = await res.json();
    renderQuoteConfig();
  } catch (err) {
    console.error("No se pudo cargar la config de cotizaciones:", err);
  }
}

addQuoteGroupBtn.addEventListener("click", async () => {
  const name = quoteGroupSelect.value;
  if (!name) return;
  const res = await fetch("/api/quote-config/groups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  quoteGroupSelect.value = "";
  await fetchQuoteConfig();
  mostrarEstadoCotizacion(res.ok ? "Grupo agregado ✓" : "No se pudo agregar", !res.ok);
});

quoteAnyoneCheck.addEventListener("change", async () => {
  const res = await fetch("/api/quote-config/anyone", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ anyoneCanQuote: quoteAnyoneCheck.checked }),
  });
  await fetchQuoteConfig();
  mostrarEstadoCotizacion(res.ok ? "Guardado ✓" : "No se pudo guardar", !res.ok);
});

addQuoteNumberBtn.addEventListener("click", async () => {
  const number = quoteNumberInput.value.trim();
  if (!number) return;
  const res = await fetch("/api/quote-config/numbers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ number }),
  });
  quoteNumberInput.value = "";
  await fetchQuoteConfig();
  mostrarEstadoCotizacion(res.ok ? "Número agregado ✓" : "No se pudo agregar", !res.ok);
});

quoteNumberInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addQuoteNumberBtn.click();
});

saveQuoteMessageBtn.addEventListener("click", async () => {
  const message = quoteMessageInput.value.trim();
  if (!message) {
    mostrarEstadoCotizacion("El mensaje no puede estar vacío", true);
    return;
  }
  const res = await fetch("/api/quote-config/message", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  await fetchQuoteConfig();
  mostrarEstadoCotizacion(res.ok ? "Mensaje guardado ✓" : "No se pudo guardar", !res.ok);
});

// ---------- Pedidos sin texto: foto / contacto / nota de voz / datos ----------
// Las cuatro listas funcionan igual, así que se manejan con el mismo código:
// cada bloque del panel lleva data-media-tipo="imagen|contacto|audio|datosCliente".
const MEDIA_LISTAS = {
  imagen: document.getElementById("imagenTriggerList"),
  contacto: document.getElementById("contactoTriggerList"),
  audio: document.getElementById("audioTriggerList"),
  datosCliente: document.getElementById("datosClienteTriggerList"),
};
const MEDIA_COLORES = {
  imagen: "bg-orange-50 text-orange-700",
  contacto: "bg-indigo-50 text-indigo-700",
  audio: "bg-green-50 text-green-700",
  datosCliente: "bg-teal-50 text-teal-700",
};
const audioSecondsInput = document.getElementById("audioSecondsInput");
const saveAudioSecondsBtn = document.getElementById("saveAudioSecondsBtn");
const audioSecondsStatus = document.getElementById("audioSecondsStatus");
const mediaTriggerStatus = document.getElementById("mediaTriggerStatus");

let mediaTriggerData = { imagen: [], contacto: [], audio: [], datosCliente: [], audioMaxSegundos: 15 };

function mostrarEstadoMedia(el, texto, esError) {
  el.textContent = texto;
  el.className = `text-xs mb-2 ${esError ? "text-brand-red" : "text-brand-green"}`;
  setTimeout(() => {
    el.textContent = "";
  }, 3000);
}

function renderMediaTriggers() {
  Object.keys(MEDIA_LISTAS).forEach((tipo) => {
    const cont = MEDIA_LISTAS[tipo];
    const nombres = mediaTriggerData[tipo] || [];
    cont.innerHTML = "";

    if (nombres.length === 0) {
      const p = document.createElement("p");
      p.className = "text-xs text-slate-400";
      p.textContent = "Ningún grupo configurado.";
      cont.appendChild(p);
      return;
    }

    nombres.forEach((name) => {
      // Avisa si el grupo guardado ya no existe en WhatsApp (le cambiaron el
      // nombre o el bot salió): si no, quedaría configurado y sin efecto.
      const existe = groupsData.some((g) => g.name.trim().toUpperCase() === name.trim().toUpperCase());
      const chip = document.createElement("div");
      chip.className = `flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${
        existe ? MEDIA_COLORES[tipo] : "bg-amber-50 text-amber-700"
      }`;

      const label = document.createElement("span");
      label.className = "truncate";
      label.textContent = existe ? name : `${name} (no encontrado)`;

      const quitar = document.createElement("button");
      quitar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
      quitar.className = "shrink-0 opacity-60 hover:opacity-100";
      quitar.addEventListener("click", async () => {
        const res = await fetch("/api/media-triggers/groups/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tipo, name }),
        });
        const data = await res.json();
        if (res.ok) {
          mediaTriggerData = data;
          renderMediaTriggers();
          mostrarEstadoMedia(mediaTriggerStatus, "Grupo quitado ✓", false);
        } else {
          mostrarEstadoMedia(mediaTriggerStatus, data.error || "No se pudo quitar", true);
        }
      });

      chip.appendChild(label);
      chip.appendChild(quitar);
      cont.appendChild(chip);
    });
  });

  // Cada desplegable ofrece solo los grupos que todavía no están en ESA lista.
  document.querySelectorAll(".media-group-select").forEach((select) => {
    const tipo = select.dataset.mediaTipo;
    const seleccionActual = select.value;
    select.innerHTML = '<option value="">— Agregar un grupo —</option>';
    groupsData
      .filter((g) => !(mediaTriggerData[tipo] || []).some((n) => n.trim().toUpperCase() === g.name.trim().toUpperCase()))
      .forEach((g) => {
        const opt = document.createElement("option");
        opt.value = g.name;
        opt.textContent = g.name;
        select.appendChild(opt);
      });
    if (seleccionActual) select.value = seleccionActual;
  });

  if (document.activeElement !== audioSecondsInput) {
    audioSecondsInput.value = mediaTriggerData.audioMaxSegundos;
  }
}

async function fetchMediaTriggers() {
  try {
    const res = await fetch("/api/media-triggers");
    mediaTriggerData = await res.json();
    renderMediaTriggers();
  } catch (err) {
    console.error("No se pudo cargar los pedidos sin texto:", err);
  }
}

document.querySelectorAll(".media-add-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const tipo = btn.dataset.mediaTipo;
    const select = document.querySelector(`.media-group-select[data-media-tipo="${tipo}"]`);
    const name = select.value;
    if (!name) return;
    const res = await fetch("/api/media-triggers/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tipo, name }),
    });
    const data = await res.json();
    if (res.ok) {
      mediaTriggerData = data;
      select.value = "";
      renderMediaTriggers();
      mostrarEstadoMedia(mediaTriggerStatus, "Grupo agregado ✓", false);
    } else {
      mostrarEstadoMedia(mediaTriggerStatus, data.error || "No se pudo agregar", true);
    }
  });
});

saveAudioSecondsBtn.addEventListener("click", async () => {
  const res = await fetch("/api/media-triggers/audio-seconds", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ segundos: audioSecondsInput.value }),
  });
  const data = await res.json();
  if (res.ok) {
    mediaTriggerData.audioMaxSegundos = data.audioMaxSegundos;
    mostrarEstadoMedia(audioSecondsStatus, `Guardado ✓ Responde a notas de voz de hasta ${data.audioMaxSegundos} seg.`, false);
  } else {
    mostrarEstadoMedia(audioSecondsStatus, data.error || "No se pudo guardar", true);
    audioSecondsInput.value = mediaTriggerData.audioMaxSegundos;
  }
});

// ---------- Delays personalizados por grupo ----------
const groupDelayList = document.getElementById("groupDelayList");
const groupDelayGroupSelect = document.getElementById("groupDelayGroupSelect");
const groupDelayValueSelect = document.getElementById("groupDelayValueSelect");
const addGroupDelayBtn = document.getElementById("addGroupDelayBtn");
let groupDelayData = [];

function renderGroupDelayValueOptions() {
  groupDelayValueSelect.innerHTML = "";
  for (let ms = 100; ms <= 1000; ms += 100) {
    const opt = document.createElement("option");
    opt.value = ms;
    opt.textContent = `${ms} ms`;
    groupDelayValueSelect.appendChild(opt);
  }
}

function renderGroupDelays() {
  groupDelayList.innerHTML = "";
  if (groupDelayData.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Ningún grupo con delay personalizado todavía.";
    groupDelayList.appendChild(p);
  } else {
    groupDelayData.forEach(({ name, delayMs }) => {
      const chip = document.createElement("div");
      chip.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm bg-fuchsia-50 text-fuchsia-700";
      const label = document.createElement("span");
      label.className = "truncate";
      label.textContent = `${name} — ${delayMs} ms`;
      const removeBtn = document.createElement("button");
      removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
      removeBtn.className = "shrink-0 opacity-60 hover:opacity-100";
      removeBtn.addEventListener("click", async () => {
        await fetch("/api/group-delays/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        await fetchGroupDelays();
      });
      chip.appendChild(label);
      chip.appendChild(removeBtn);
      groupDelayList.appendChild(chip);
    });
  }

  const seleccionActual = groupDelayGroupSelect.value;
  groupDelayGroupSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.name;
    opt.textContent = g.name;
    groupDelayGroupSelect.appendChild(opt);
  });
  if (seleccionActual) groupDelayGroupSelect.value = seleccionActual;
}

async function fetchGroupDelays() {
  try {
    const res = await fetch("/api/group-delays");
    const data = await res.json();
    groupDelayData = data.delays || [];
    renderGroupDelays();
  } catch (err) {
    console.error("No se pudo cargar los delays por grupo:", err);
  }
}

addGroupDelayBtn.addEventListener("click", async () => {
  const name = groupDelayGroupSelect.value;
  if (!name) return;
  const delayMs = parseInt(groupDelayValueSelect.value, 10);
  await fetch("/api/group-delays", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, delayMs }),
  });
  await fetchGroupDelays();
});

// ---------- Mover grupo de sector ----------
function populateMoveSelects() {
  const grupoActual = moveGroupSelect.value;
  moveGroupSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = g.name;
    moveGroupSelect.appendChild(opt);
  });
  if (grupoActual) moveGroupSelect.value = grupoActual;

  const sectorActual = moveSectorSelect.value;
  moveSectorSelect.innerHTML = '<option value="">— Mover a sector —</option>';
  sectorDefs.forEach((s) => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    moveSectorSelect.appendChild(opt);
  });
  if (sectorActual) moveSectorSelect.value = sectorActual;
}

moveGroupBtn.addEventListener("click", async () => {
  const groupId = moveGroupSelect.value;
  const sectorId = moveSectorSelect.value;
  if (!groupId) {
    alert("Primero elige un grupo.");
    return;
  }
  if (!sectorId) {
    alert("Elige a qué sector moverlo.");
    return;
  }
  try {
    await fetch(`/api/groups/${encodeURIComponent(groupId)}/sector`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sectorId }),
    });
    const grupo = groupsData.find((g) => g.id === groupId);
    if (grupo) grupo.sectorId = sectorId;
    renderSectors(searchInput.value);
    moveGroupSelect.value = "";
    moveSectorSelect.value = "";
  } catch (err) {
    console.error("No se pudo mover el grupo de sector:", err);
  }
});

// ---------- Grupo: remarcar / sin remarcar (override en cualquier sentido) ----------
function populateNoRemarcarSelect() {
  const seleccionActual = noRemarcarGroupSelect.value;
  noRemarcarGroupSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = g.name;
    noRemarcarGroupSelect.appendChild(opt);
  });
  if (seleccionActual) noRemarcarGroupSelect.value = seleccionActual;
  updateRemarcarOverrideUI();
}

function updateRemarcarOverrideUI() {
  const groupId = noRemarcarGroupSelect.value;
  if (!groupId) {
    remarcarOverrideSelect.disabled = true;
    remarcarOverrideSelect.innerHTML = '<option value="">— Elige un grupo primero —</option>';
    saveRemarcarOverrideBtn.disabled = true;
    saveRemarcarOverrideBtn.className =
      "w-full rounded-xl px-4 py-2.5 text-sm font-semibold bg-slate-300 text-slate-500 active:scale-95 transition-all";
    return;
  }
  const grupo = groupsData.find((g) => g.id === groupId);
  remarcarOverrideSelect.disabled = false;
  remarcarOverrideSelect.innerHTML = `
    <option value="">— Usar el del sector —</option>
    <option value="no_remarcar">🔇 Forzar sin remarcar</option>
    <option value="remarcar">💬 Forzar remarcar</option>
  `;
  remarcarOverrideSelect.value = grupo?.remarcarOverride || "";
  saveRemarcarOverrideBtn.disabled = false;
  saveRemarcarOverrideBtn.className =
    "w-full rounded-xl px-4 py-2.5 text-sm font-semibold bg-cyan-600 text-white active:scale-95 transition-all";
}

noRemarcarGroupSelect.addEventListener("change", updateRemarcarOverrideUI);

saveRemarcarOverrideBtn.addEventListener("click", async () => {
  const groupId = noRemarcarGroupSelect.value;
  if (!groupId) return;
  const override = remarcarOverrideSelect.value || null;
  try {
    await fetch(`/api/groups/${encodeURIComponent(groupId)}/remarcar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ override }),
    });
    const grupo = groupsData.find((g) => g.id === groupId);
    if (grupo) grupo.remarcarOverride = override;
    renderSectors(searchInput.value);
  } catch (err) {
    console.error("No se pudo cambiar el override de remarcar del grupo:", err);
  }
});

// ---------- Mensajes programados (texto + foto opcional, a horas fijas) ----------
const broadcastsList = document.getElementById("broadcastsList");
const newBroadcastNombre = document.getElementById("newBroadcastNombre");
const newBroadcastTexto = document.getElementById("newBroadcastTexto");
const newBroadcastImagen = document.getElementById("newBroadcastImagen");
const newBroadcastImagenPreview = document.getElementById("newBroadcastImagenPreview");
const removeBroadcastImagenBtn = document.getElementById("removeBroadcastImagenBtn");
const newBroadcastGroups = document.getElementById("newBroadcastGroups");
const broadcastGroupSearch = document.getElementById("broadcastGroupSearch");
const broadcastGroupsSelected = document.getElementById("broadcastGroupsSelected");
const broadcastGroupsClearBtn = document.getElementById("broadcastGroupsClearBtn");
const newBroadcastHorariosList = document.getElementById("newBroadcastHorariosList");
const newBroadcastHorarioInput = document.getElementById("newBroadcastHorarioInput");
const addBroadcastHorarioBtn = document.getElementById("addBroadcastHorarioBtn");
const addBroadcastBtn = document.getElementById("addBroadcastBtn");
const cancelBroadcastEditBtn = document.getElementById("cancelBroadcastEditBtn");
const broadcastFormTitle = document.getElementById("broadcastFormTitle");

let broadcastHorarios = [];
let editingBroadcastId = null;
let quitarImagenExistente = false;

// Los grupos elegidos viven acá y NO en los checkboxes del DOM: con el
// buscador, un grupo ya marcado puede quedar fuera del filtro y su
// checkbox deja de existir. Si se leyera del DOM al guardar (como antes),
// esos grupos se perderían sin aviso.
let broadcastGruposElegidos = new Set();

function renderBroadcastGroupsResumen() {
  const total = broadcastGruposElegidos.size;
  broadcastGroupsClearBtn.classList.toggle("hidden", total === 0);
  if (total === 0) {
    broadcastGroupsSelected.textContent = "Ninguno seleccionado";
    broadcastGroupsSelected.className = "text-[11px] text-slate-400 mb-1";
    return;
  }
  // Se listan por nombre para poder confirmar la selección aunque el
  // buscador los tenga ocultos en ese momento.
  const nombres = groupsData
    .filter((g) => broadcastGruposElegidos.has(g.id))
    .map((g) => g.name);
  broadcastGroupsSelected.textContent = `${total} seleccionado${total === 1 ? "" : "s"}: ${nombres.join(", ")}`;
  broadcastGroupsSelected.className = "text-[11px] text-brand-green font-semibold mb-1";
}

function renderBroadcastGroupsChecklist(seleccionados) {
  if (seleccionados !== undefined) {
    broadcastGruposElegidos = new Set(seleccionados || []);
    broadcastGroupSearch.value = "";
  }
  renderBroadcastGroupsResumen();

  newBroadcastGroups.innerHTML = "";
  if (groupsData.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "No hay grupos disponibles (conecta el bot primero).";
    newBroadcastGroups.appendChild(p);
    return;
  }

  const filtro = broadcastGroupSearch.value.trim().toLowerCase();
  const visibles = filtro
    ? groupsData.filter((g) => g.name.toLowerCase().includes(filtro))
    : groupsData;

  if (visibles.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = `Ningún grupo con "${broadcastGroupSearch.value.trim()}".`;
    newBroadcastGroups.appendChild(p);
    return;
  }

  visibles.forEach((g) => {
    const label = document.createElement("label");
    label.className = "flex items-center gap-2 text-sm text-slate-700 py-0.5";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = g.id;
    checkbox.checked = broadcastGruposElegidos.has(g.id);
    checkbox.className = "shrink-0";
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) broadcastGruposElegidos.add(g.id);
      else broadcastGruposElegidos.delete(g.id);
      renderBroadcastGroupsResumen();
    });
    const span = document.createElement("span");
    span.className = "truncate";
    span.textContent = g.name;
    label.appendChild(checkbox);
    label.appendChild(span);
    newBroadcastGroups.appendChild(label);
  });
}

// Al escribir se repinta la lista filtrada, sin tocar lo ya elegido
// (por eso se llama sin argumento).
broadcastGroupSearch.addEventListener("input", () => renderBroadcastGroupsChecklist());

broadcastGroupsClearBtn.addEventListener("click", () => {
  broadcastGruposElegidos.clear();
  renderBroadcastGroupsChecklist();
});

function renderBroadcastHorariosChips() {
  newBroadcastHorariosList.innerHTML = "";
  broadcastHorarios.forEach((h) => {
    const chip = document.createElement("span");
    chip.className = "inline-flex items-center gap-1 bg-slate-100 text-slate-600 rounded-full pl-2.5 pr-1.5 py-1 text-xs";
    chip.textContent = h;
    const del = document.createElement("button");
    del.innerHTML = '<i class="fa-solid fa-xmark"></i>';
    del.className = "w-4 h-4 flex items-center justify-center text-slate-400 hover:text-rose-600";
    del.addEventListener("click", () => {
      broadcastHorarios = broadcastHorarios.filter((x) => x !== h);
      renderBroadcastHorariosChips();
    });
    chip.appendChild(del);
    newBroadcastHorariosList.appendChild(chip);
  });
}

addBroadcastHorarioBtn.addEventListener("click", () => {
  const valor = newBroadcastHorarioInput.value;
  if (!valor) return;
  if (!broadcastHorarios.includes(valor)) {
    broadcastHorarios.push(valor);
    broadcastHorarios.sort();
    renderBroadcastHorariosChips();
  }
  newBroadcastHorarioInput.value = "";
});

function resetBroadcastForm() {
  editingBroadcastId = null;
  quitarImagenExistente = false;
  newBroadcastNombre.value = "";
  newBroadcastTexto.value = "";
  newBroadcastImagen.value = "";
  newBroadcastImagenPreview.classList.add("hidden");
  newBroadcastImagenPreview.src = "";
  removeBroadcastImagenBtn.classList.add("hidden");
  broadcastHorarios = [];
  renderBroadcastHorariosChips();
  renderBroadcastGroupsChecklist([]);
  addBroadcastBtn.textContent = "Guardar mensaje programado";
  broadcastFormTitle.innerHTML = '<i class="fa-solid fa-plus"></i> AGREGAR MENSAJE PROGRAMADO';
  cancelBroadcastEditBtn.classList.add("hidden");
}

removeBroadcastImagenBtn.addEventListener("click", () => {
  quitarImagenExistente = true;
  newBroadcastImagenPreview.classList.add("hidden");
  removeBroadcastImagenBtn.classList.add("hidden");
});

cancelBroadcastEditBtn.addEventListener("click", () => {
  resetBroadcastForm();
});

function iniciarEdicionBroadcast(b) {
  editingBroadcastId = b.id;
  quitarImagenExistente = false;
  newBroadcastNombre.value = b.nombre;
  newBroadcastTexto.value = b.texto || "";
  newBroadcastImagen.value = "";
  broadcastHorarios = (b.horarios || []).slice();
  renderBroadcastHorariosChips();
  renderBroadcastGroupsChecklist(b.groupIds || []);
  if (b.imagenArchivo) {
    newBroadcastImagenPreview.src = `/api/broadcasts/${encodeURIComponent(b.id)}/image?t=${Date.now()}`;
    newBroadcastImagenPreview.classList.remove("hidden");
    removeBroadcastImagenBtn.classList.remove("hidden");
  } else {
    newBroadcastImagenPreview.classList.add("hidden");
    removeBroadcastImagenBtn.classList.add("hidden");
  }
  addBroadcastBtn.textContent = "Guardar cambios";
  broadcastFormTitle.innerHTML = `<i class="fa-solid fa-pen"></i> EDITANDO "${b.nombre}"`;
  cancelBroadcastEditBtn.classList.remove("hidden");
}

function textoHorarios(horarios) {
  return (horarios || []).join(", ");
}

function renderBroadcastsList(lista) {
  broadcastsList.innerHTML = "";
  if (lista.length === 0) {
    const p = document.createElement("p");
    p.className = "text-sm text-slate-400";
    p.textContent = "No hay mensajes programados todavía.";
    broadcastsList.appendChild(p);
    return;
  }
  lista.forEach((b) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border p-3 " + (b.activo ? "bg-white border-slate-200" : "bg-slate-50 border-slate-200 opacity-70");

    const top = document.createElement("div");
    top.className = "flex items-start justify-between gap-2";
    const info = document.createElement("div");
    info.className = "min-w-0";
    const nombre = document.createElement("p");
    nombre.className = "text-sm font-semibold text-slate-800 truncate";
    nombre.textContent = b.nombre + (b.imagenArchivo ? " 📷" : "");
    const meta = document.createElement("p");
    meta.className = "text-xs text-slate-400 mt-0.5";
    meta.textContent = `${textoHorarios(b.horarios)} · ${b.groupIds.length} grupo${b.groupIds.length === 1 ? "" : "s"} · ${b.activo ? "activo" : "desactivado"}`;
    info.appendChild(nombre);
    info.appendChild(meta);
    top.appendChild(info);

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-1 shrink-0";

    const btnToggle = document.createElement("button");
    btnToggle.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnToggle.title = b.activo ? "Desactivar" : "Activar";
    btnToggle.innerHTML = b.activo ? '<i class="fa-solid fa-toggle-on text-brand-green"></i>' : '<i class="fa-solid fa-toggle-off"></i>';
    btnToggle.addEventListener("click", async () => {
      await fetch(`/api/broadcasts/${encodeURIComponent(b.id)}/active`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activo: !b.activo }),
      });
      fetchBroadcasts();
    });
    acciones.appendChild(btnToggle);

    const btnEdit = document.createElement("button");
    btnEdit.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnEdit.title = "Editar";
    btnEdit.innerHTML = '<i class="fa-solid fa-pen"></i>';
    btnEdit.addEventListener("click", () => iniciarEdicionBroadcast(b));
    acciones.appendChild(btnEdit);

    const btnDel = document.createElement("button");
    btnDel.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-brand-red active:scale-90 transition-all";
    btnDel.title = "Eliminar";
    btnDel.innerHTML = '<i class="fa-solid fa-trash"></i>';
    btnDel.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar el mensaje programado "${b.nombre}"?`)) return;
      await fetch(`/api/broadcasts/${encodeURIComponent(b.id)}`, { method: "DELETE" });
      if (editingBroadcastId === b.id) resetBroadcastForm();
      fetchBroadcasts();
    });
    acciones.appendChild(btnDel);

    top.appendChild(acciones);
    card.appendChild(top);
    if (b.texto) {
      const texto = document.createElement("p");
      texto.className = "text-xs text-slate-500 mt-1.5 break-words";
      texto.textContent = b.texto;
      card.appendChild(texto);
    }
    broadcastsList.appendChild(card);
  });
}

async function fetchBroadcasts() {
  try {
    const res = await fetch("/api/broadcasts");
    const data = await res.json();
    renderBroadcastsList(data.broadcasts || []);
  } catch (err) {
    console.error("No se pudo obtener los mensajes programados:", err);
  }
}

addBroadcastBtn.addEventListener("click", async () => {
  const nombre = newBroadcastNombre.value.trim();
  const texto = newBroadcastTexto.value.trim();
  // Se lee del Set y NO de los checkboxes: con el buscador puesto, los
  // grupos elegidos que no coinciden con el filtro no están en el DOM.
  const groupIds = Array.from(broadcastGruposElegidos);
  if (!nombre) {
    alert("Ponle un nombre al mensaje programado.");
    return;
  }
  if (groupIds.length === 0) {
    alert("Elige al menos un grupo.");
    return;
  }
  if (broadcastHorarios.length === 0) {
    alert("Agrega al menos un horario.");
    return;
  }
  const body = { nombre, texto, groupIds, horarios: broadcastHorarios };

  try {
    let broadcastId = editingBroadcastId;
    if (editingBroadcastId) {
      const res = await fetch(`/api/broadcasts/${encodeURIComponent(editingBroadcastId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        alert(data.error || "No se pudo guardar los cambios.");
        return;
      }
      if (quitarImagenExistente) {
        await fetch(`/api/broadcasts/${encodeURIComponent(editingBroadcastId)}/image`, { method: "DELETE" });
      }
    } else {
      const res = await fetch("/api/broadcasts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        alert(data.error || "No se pudo guardar.");
        return;
      }
      broadcastId = data.broadcast.id;
    }

    const archivo = newBroadcastImagen.files[0];
    if (archivo && broadcastId) {
      const formData = new FormData();
      formData.append("imagen", archivo);
      await fetch(`/api/broadcasts/${encodeURIComponent(broadcastId)}/image`, { method: "POST", body: formData });
    }

    resetBroadcastForm();
    await fetchBroadcasts();
  } catch (err) {
    console.error("No se pudo guardar el mensaje programado:", err);
  }
});

// ---------- Buscador para los desplegables de grupos ----------
// Con 358 grupos, elegir uno en un desplegable es bajar y bajar. Esto le
// pone un buscador arriba a cualquier <select> de grupos, sin tocar el
// código que lo llena.
//
// Cada sección rearma su propio desplegable cuando refresca (al mover un
// grupo, al agregar uno a una lista...). Por eso hay un MutationObserver:
// si las opciones cambian por fuera, se vuelve a tomar la lista completa y
// se reaplica el filtro que estaba puesto. Sin eso, el buscador quedaría
// mostrando una lista vieja.
function hacerSelectBuscable(select, placeholder = "Buscar grupo...") {
  if (!select || select.dataset.buscable) return;
  select.dataset.buscable = "1";

  const caja = document.createElement("div");
  caja.className = "relative mb-1.5";
  const lupa = document.createElement("i");
  lupa.className = "fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.className =
    "w-full bg-white rounded-xl py-2 pl-8 pr-3 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-green/40";
  caja.appendChild(lupa);
  caja.appendChild(input);

  // Algunos desplegables viven dentro de una fila (select + botón "+").
  // Ahí el buscador va ARRIBA de toda la fila: si se mete dentro, se
  // reparte el ancho con el botón y los tres quedan apretados.
  const contenedor = select.parentNode;
  const enFila = contenedor && getComputedStyle(contenedor).display === "flex";
  const anclaje = enFila ? contenedor : select;
  anclaje.parentNode.insertBefore(caja, anclaje);

  let todas = [];

  const tomarLista = () => {
    todas = Array.from(select.options).map((o) => ({ value: o.value, text: o.textContent }));
  };

  const observar = () => observador.observe(select, { childList: true });

  function aplicar() {
    const q = input.value.trim().toLowerCase();
    const seleccion = select.value;

    // Se corta la observación mientras repintamos. El callback del
    // MutationObserver es asíncrono, así que una bandera booleana NO
    // alcanza: para cuando corre, ya habría vuelto a false y se tomaría
    // nuestro propio repintado como un cambio externo (bucle infinito, y
    // además la lista "completa" pasaría a ser la ya filtrada).
    observador.disconnect();
    select.innerHTML = "";
    todas.forEach((o) => {
      // La opción vacía ("— Selecciona un grupo —") no se filtra nunca.
      if (q && o.value && !o.text.toLowerCase().includes(q)) return;
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.text;
      select.appendChild(opt);
    });
    observador.takeRecords(); // descarta lo que generamos nosotros
    observar();

    if (seleccion && Array.from(select.options).some((o) => o.value === seleccion)) {
      select.value = seleccion;
    }
  }

  const observador = new MutationObserver(() => {
    tomarLista();
    if (input.value.trim()) aplicar();
  });

  tomarLista();
  observar();
  input.addEventListener("input", aplicar);
}

function activarBuscadoresDeGrupos() {
  [
    "probarGrupoSelect",
    "specialGroupSelect",
    "exceptionGroupSelect",
    "moveGroupSelect",
    "noRemarcarGroupSelect",
    "quoteGroupSelect",
    "groupDelayGroupSelect",
    "groupTimeWindowSelect",
    "aiEjemploAlcance",
  ].forEach((id) => hacerSelectBuscable(document.getElementById(id)));
  document.querySelectorAll(".media-group-select").forEach((s) => hacerSelectBuscable(s));
}

// ---------- Probar una frase (diagnóstico) ----------
// Solo explica qué haría el bot con esa frase. No manda nada a WhatsApp.
// Si no la detecta ofrece agregarla como frase especial del grupo, pero
// eso es un clic aparte: la herramienta por sí sola no cambia nada.
const probarGrupoSelect = document.getElementById("probarGrupoSelect");
const probarTextoInput = document.getElementById("probarTextoInput");
const probarNumeroInput = document.getElementById("probarNumeroInput");
const probarFraseBtn = document.getElementById("probarFraseBtn");
const probarResultado = document.getElementById("probarResultado");

function poblarProbarGrupos() {
  const seleccionActual = probarGrupoSelect.value;
  probarGrupoSelect.innerHTML = '<option value="">— ¿En qué grupo? —</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = g.name;
    probarGrupoSelect.appendChild(opt);
  });
  if (seleccionActual) probarGrupoSelect.value = seleccionActual;
}

function renderProbarResultado(data, groupId, frase) {
  probarResultado.innerHTML = "";
  const responde = data.responde ?? data.detecta;
  probarResultado.className = `mt-2 rounded-xl border p-3 text-xs ${
    responde ? "bg-green-50 border-green-200" : "bg-rose-50 border-rose-200"
  }`;

  const titulo = document.createElement("p");
  titulo.className = `font-bold ${responde ? "text-green-800" : "text-rose-800"}`;
  titulo.textContent = responde ? `✅ Sí respondería "${data.respuesta}"` : "❌ No respondería";
  probarResultado.appendChild(titulo);

  const sub = document.createElement("p");
  sub.className = "mt-1 text-slate-600";
  if (responde) {
    sub.textContent =
      `Detectó: "${data.keyword}"` + (data.sinRemarcar ? " · responde sin citar" : " · citando el mensaje");
  } else if (data.motivo) {
    // Por qué no, bien a la vista (antes quedaba entre las líneas grises).
    sub.className = "mt-1.5 text-sm text-rose-900";
    const b = document.createElement("b");
    b.textContent = "Por qué: ";
    sub.appendChild(b);
    sub.appendChild(document.createTextNode(data.motivo.texto));
  } else {
    sub.textContent = data.contexto || "Ninguna palabra clave coincide con esa frase.";
  }
  probarResultado.appendChild(sub);

  // La frase con la palabra culpable en rojo (y la palabra clave en verde).
  const marcadas = [
    ...(data.motivo?.palabras || []).map((p) => ({ ...p, clase: "bg-rose-200 text-rose-900 font-bold rounded px-0.5" })),
    ...(data.motivo?.clave ? [{ ...data.motivo.clave, clase: "bg-green-200 text-green-900 font-bold rounded px-0.5" }] : []),
  ];
  if (!responde && data.texto && marcadas.length) {
    probarResultado.appendChild(fraseMarcada(data.texto, marcadas));
  }

  // Botón para quitar cada palabra excluida que frena la frase. Vale para
  // todos los grupos, así que se pregunta antes.
  if (!responde && data.motivo?.tipo === "excluida") {
    data.motivo.palabras.forEach((p) => {
      const quitar = document.createElement("button");
      quitar.className =
        "w-full mt-2 rounded-xl px-3 py-2 text-xs font-semibold bg-brand-red text-white active:scale-95 transition-all";
      quitar.textContent = `Quitar "${p.keyword}" de palabras excluidas (todos los grupos)`;
      quitar.addEventListener("click", async () => {
        const ok = confirm(
          `Esto vale para TODOS los grupos: los mensajes con "${p.keyword}" ya no se van a frenar.\n\n¿Quitar "${p.keyword}" de las palabras excluidas?`
        );
        if (!ok) return;
        quitar.disabled = true;
        try {
          const res = await fetch("/api/keywords/excluded/quitar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phrase: p.keyword }),
          });
          const r = await res.json();
          if (res.ok) {
            quitar.textContent =
              r.origen === "fabrica"
                ? `"${p.keyword}" desactivada ✓ — vuelve a probar (se reactiva en Keywords excluidas)`
                : `"${p.keyword}" quitada ✓ — vuelve a probar`;
            quitar.className = "w-full mt-2 rounded-xl px-3 py-2 text-xs font-semibold bg-brand-green text-white";
            fetchKeywords();
          } else {
            quitar.textContent = r.error || "No se pudo quitar";
            quitar.disabled = false;
          }
        } catch (err) {
          quitar.textContent = "No se pudo quitar";
          quitar.disabled = false;
        }
      });
      probarResultado.appendChild(quitar);
    });
  }

  if (data.pasos?.length) {
    const lista = document.createElement("div");
    lista.className = "mt-2 pt-2 border-t border-slate-200 space-y-0.5 text-slate-500";
    data.pasos.forEach((p) => {
      const fila = document.createElement("p");
      fila.textContent = `· ${p.nombre}: ${p.detalle}`;
      lista.appendChild(fila);
    });
    probarResultado.appendChild(lista);
  }

  if (data.advertencias?.length) {
    const av = document.createElement("div");
    av.className = "mt-2 pt-2 border-t border-slate-200 space-y-0.5 text-amber-700";
    data.advertencias.forEach((a) => {
      const fila = document.createElement("p");
      fila.textContent = `⚠️ ${a}`;
      av.appendChild(fila);
    });
    probarResultado.appendChild(av);
  }

  // El arreglo queda a un clic, pero lo decide el usuario. Con una palabra
  // excluida, agregarla como frase especial del grupo la deja pasar SOLO ahí.
  if (!data.detecta && !data.contexto) {
    const agregar = document.createElement("button");
    agregar.className =
      "w-full mt-2 rounded-xl px-3 py-2 text-xs font-semibold bg-brand-orange text-white active:scale-95 transition-all";
    agregar.textContent =
      data.motivo?.tipo === "excluida" ? "Permitir esta frase solo en este grupo" : "Agregar esta frase a este grupo";
    agregar.addEventListener("click", async () => {
      agregar.disabled = true;
      try {
        const res = await fetch(`/api/keywords/special/${encodeURIComponent(groupId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phrase: frase }),
        });
        const r = await res.json();
        if (res.ok) {
          agregar.textContent = "Agregada ✓ — vuelve a probar para confirmar";
          agregar.className = "w-full mt-2 rounded-xl px-3 py-2 text-xs font-semibold bg-brand-green text-white";
          fetchKeywords();
        } else {
          agregar.textContent = r.error || "No se pudo agregar";
          agregar.disabled = false;
        }
      } catch (err) {
        agregar.textContent = "No se pudo agregar";
        agregar.disabled = false;
      }
    });
    probarResultado.appendChild(agregar);
  }

  agregarPreguntaAlFiltro(data, groupId, frase);

  probarResultado.classList.remove("hidden");
}

// La frase con partes marcadas (sin innerHTML: el texto viene del usuario).
function fraseMarcada(texto, marcas) {
  const p = document.createElement("p");
  p.className = "mt-2 rounded-lg bg-white border border-slate-200 px-2.5 py-2 text-sm text-slate-700 break-words";
  const orden = [...marcas].sort((a, b) => a.index - b.index);
  let pos = 0;
  orden.forEach((m) => {
    if (m.index < pos) return; // se pisa con otra: queda la primera
    if (m.index > pos) p.appendChild(document.createTextNode(texto.slice(pos, m.index)));
    const span = document.createElement("span");
    span.className = m.clase;
    span.textContent = texto.slice(m.index, m.index + m.length);
    p.appendChild(span);
    pos = m.index + m.length;
  });
  if (pos < texto.length) p.appendChild(document.createTextNode(texto.slice(pos)));
  return p;
}

// ---------- Preguntar al filtro 🧠 ----------
// Lo de arriba explica las palabras clave; esto dice qué opina el filtro
// inteligente de esa frase en ese grupo, y por qué. Si no la sabe, le
// pregunta de verdad a la IA, pero no guarda nada ni manda nada a WhatsApp.
function nombreDeGrupo(groupId, respaldo) {
  return groupsData.find((g) => g.id === groupId)?.name || respaldo || "ese local";
}

function textoHoraFiltro(hora) {
  if (!hora) return "";
  if (typeof hora.minutos === "number") return `sale en ${hora.minutos} min`;
  if (typeof hora.hour === "number") {
    return `sale a las ${String(hora.hour).padStart(2, "0")}:${String(hora.minute).padStart(2, "0")}`;
  }
  return "";
}

function parrafo(texto, clase) {
  const p = document.createElement("p");
  p.className = clase;
  p.textContent = texto;
  return p;
}

function agregarPreguntaAlFiltro(data, groupId, frase) {
  const caja = document.createElement("div");
  caja.className = "mt-2 pt-2 border-t border-slate-200";
  const btn = document.createElement("button");
  btn.className =
    "w-full rounded-xl px-3 py-2 text-xs font-semibold bg-violet-600 text-white active:scale-95 transition-all";
  btn.textContent = "🧠 Preguntar al filtro";
  const respuesta = document.createElement("div");
  caja.appendChild(btn);
  caja.appendChild(respuesta);

  const preguntar = async (fresco) => {
    btn.disabled = true;
    btn.textContent = "🧠 Preguntando…";
    try {
      const res = await fetch("/api/probar-filtro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texto: frase, groupId, keyword: data.keyword, fresco }),
      });
      const r = await res.json();
      if (res.ok) {
        renderRespuestaFiltro(respuesta, r, data, groupId, frase, () => preguntar(true));
      } else {
        respuesta.className = "mt-2 rounded-xl border p-3 bg-rose-50 border-rose-200 text-rose-800";
        respuesta.textContent = r.error || "No se pudo preguntar";
      }
    } catch (err) {
      respuesta.className = "mt-2 rounded-xl border p-3 bg-rose-50 border-rose-200 text-rose-800";
      respuesta.textContent = "No se pudo preguntar";
    }
    btn.disabled = false;
    btn.textContent = "🧠 Preguntar al filtro";
  };
  btn.addEventListener("click", () => preguntar(false));
  probarResultado.appendChild(caja);
}

function renderRespuestaFiltro(cont, r, data, groupId, frase, preguntarDeNuevo) {
  cont.innerHTML = "";

  if (r.fuente === "error" || r.fuente === null) {
    cont.className = "mt-2 rounded-xl border p-3 bg-amber-50 border-amber-200 text-amber-800";
    cont.appendChild(
      parrafo(
        r.fuente === null
          ? "⏸️ El filtro está apagado (falta la llave ANTHROPIC_API_KEY): el bot responde solo con las palabras clave."
          : `No se pudo preguntar: ${r.error}. En el bot de verdad, si la IA falla, el bot marca igual.`,
        ""
      )
    );
    renderEnsenarFrase(cont, frase, groupId);
    return;
  }

  cont.className = `mt-2 rounded-xl border p-3 ${
    r.esPedido ? "bg-green-50 border-green-200" : "bg-rose-50 border-rose-200"
  }`;
  cont.appendChild(
    parrafo(
      `🧠 El filtro dice: ${r.esPedido ? "✅ Sí es pedido" : "❌ No es pedido"}`,
      `font-bold ${r.esPedido ? "text-green-800" : "text-rose-800"}`
    )
  );
  const esEnsenada = String(r.fuente).startsWith("ejemplo");
  if (!r.esPedido && !esEnsenada) {
    cont.appendChild(parrafo(`Motivo: ${r.motivo || "no dijo en cuál de los casos encaja"}`, "mt-1 text-slate-700"));
  } else if (r.hora) {
    cont.appendChild(parrafo(`Para cuándo: ${textoHoraFiltro(r.hora)}`, "mt-1 text-slate-700"));
  }

  const origen = {
    ia: `Le preguntó a la IA ahora mismo (tardó ${((r.ms || 0) / 1000).toFixed(1)} s).`,
    memoria: "Ya la tenía aprendida, así que no le preguntó de nuevo.",
    correccion: "Lo decidiste tú en «Lo que aprendió».",
    "ejemplo-local": "Decide la frase que le enseñaste para este local.",
    "ejemplo-global": "Decide la frase que le enseñaste para todos los locales.",
  }[r.fuente];
  if (origen) cont.appendChild(parrafo(origen, "mt-1 text-slate-500"));

  if (r.fuente === "ia" && r.tope && r.ms > r.tope) {
    cont.appendChild(
      parrafo(
        `⚠️ En el bot de verdad no espera más de ${r.tope / 1000} s: si tarda así, marca igual sin esperar.`,
        "mt-1 text-amber-700"
      )
    );
  }
  if (r.fuente === "ia" && r.recordada && r.recordada.esPedido !== r.esPedido) {
    cont.appendChild(
      parrafo(
        `⚠️ Antes había aprendido que ${r.recordada.esPedido ? "SÍ" : "NO"} es pedido, y el bot sigue usando eso. ` +
          "Si quieres cambiarlo, enséñale la frase aquí abajo.",
        "mt-1 text-amber-700"
      )
    );
  }
  if (data.filtroNoOpina && !esEnsenada) {
    cont.appendChild(
      parrafo(`Ojo: en el bot de verdad el filtro no revisa esta frase (${data.filtroNoOpina}).`, "mt-1 text-slate-500")
    );
  }

  if (r.fuente === "memoria") {
    const otraVez = document.createElement("button");
    otraVez.className =
      "w-full mt-2 rounded-xl px-3 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-600 active:scale-95 transition-all";
    otraVez.textContent = "Preguntar de nuevo a la IA";
    otraVez.addEventListener("click", preguntarDeNuevo);
    cont.appendChild(otraVez);
  }

  renderEnsenarFrase(cont, frase, groupId);
}

// Enseñarle la frase recién probada, sin tener que copiarla abajo.
function renderEnsenarFrase(cont, frase, groupId) {
  const fila = document.createElement("div");
  fila.className = "mt-2 pt-2 border-t border-slate-200";
  fila.appendChild(parrafo("Enseñarle esta frase:", "font-semibold text-slate-600"));

  const alcance = document.createElement("select");
  alcance.className = "w-full mt-1 bg-white rounded-lg px-2 py-2 text-xs border border-slate-200";
  [
    [groupId, `🏪 Solo en ${nombreDeGrupo(groupId)}`],
    ["", "🌎 Todos los locales"],
  ].forEach(([valor, texto]) => {
    const opt = document.createElement("option");
    opt.value = valor;
    opt.textContent = texto;
    alcance.appendChild(opt);
  });
  fila.appendChild(alcance);

  const botones = document.createElement("div");
  botones.className = "grid grid-cols-2 gap-2 mt-1.5";
  const msg = parrafo("", "hidden mt-1.5");
  [
    [true, "✅ Sí es pedido", "bg-green-600"],
    [false, "❌ No es pedido", "bg-rose-600"],
  ].forEach(([esPedido, texto, color]) => {
    const b = document.createElement("button");
    b.className = `rounded-lg px-2 py-2 text-xs font-semibold text-white active:scale-95 transition-all ${color}`;
    b.textContent = texto;
    b.addEventListener("click", async () => {
      botones.querySelectorAll("button").forEach((x) => (x.disabled = true));
      try {
        const r = await ensenarFrase({ texto: frase, esPedido, groupId: alcance.value || null });
        msg.className = "mt-1.5 text-green-700";
        msg.textContent = mensajeEnsenado(r);
      } catch (err) {
        msg.className = "mt-1.5 text-rose-700";
        msg.textContent = err.message;
      }
      botones.querySelectorAll("button").forEach((x) => (x.disabled = false));
    });
    botones.appendChild(b);
  });
  fila.appendChild(botones);
  fila.appendChild(msg);
  cont.appendChild(fila);
}

probarFraseBtn.addEventListener("click", async () => {
  const groupId = probarGrupoSelect.value;
  const texto = probarTextoInput.value.trim();
  if (!groupId || !texto) {
    probarResultado.className = "mt-2 rounded-xl border p-3 text-xs bg-amber-50 border-amber-200 text-amber-800";
    probarResultado.textContent = "Elige el grupo y escribe la frase.";
    probarResultado.classList.remove("hidden");
    return;
  }
  probarFraseBtn.disabled = true;
  try {
    const res = await fetch("/api/probar-frase", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texto, groupId, numero: probarNumeroInput.value.trim() }),
    });
    const data = await res.json();
    if (res.ok) {
      renderProbarResultado(data, groupId, texto);
    } else {
      probarResultado.className = "mt-2 rounded-xl border p-3 text-xs bg-rose-50 border-rose-200 text-rose-800";
      probarResultado.textContent = data.error || "No se pudo probar";
      probarResultado.classList.remove("hidden");
    }
  } catch (err) {
    probarResultado.className = "mt-2 rounded-xl border p-3 text-xs bg-rose-50 border-rose-200 text-rose-800";
    probarResultado.textContent = "No se pudo probar";
    probarResultado.classList.remove("hidden");
  }
  probarFraseBtn.disabled = false;
});

// ---------- Filtro inteligente: lo que fue aprendiendo ----------
// Muestra qué decidió con cada frase nueva y deja corregirlo. Una corrección
// a mano queda marcada para siempre: esa frase ya no se vuelve a consultar.
const aiFilterEstado = document.getElementById("aiFilterEstado");
const aiDecisionList = document.getElementById("aiDecisionList");
const aiDecisionEmpty = document.getElementById("aiDecisionEmpty");
const aiDecisionToggleBtn = document.getElementById("aiDecisionToggleBtn");
const aiDecisionResumen = document.getElementById("aiDecisionResumen");
const aiDecisionChevron = document.getElementById("aiDecisionChevron");
const aiDecisionPanel = document.getElementById("aiDecisionPanel");
const aiDecisionVerTodasBtn = document.getElementById("aiDecisionVerTodasBtn");

// La lista crece sin parar (una entrada por frase nueva), así que va plegada
// y mostrando primero las rojas, que son las únicas que hay que revisar. Las
// verdes quedan detrás de "ver todas": están bien, no hay nada que hacer con
// ellas, y llenaban la pantalla.
let aiDecisionAbierta = false;
let aiDecisionVerTodas = false;

// La hora que entendió la IA, si es que el mensaje mencionaba una. Solo se
// muestra cuando las reglas de siempre no la habrían visto — igual sirve para
// notar si entendió cualquier cosa.
function textoHoraAprendida(hora) {
  if (!hora) return "";
  if (typeof hora.minutos === "number") return ` · sale en ${hora.minutos} min`;
  if (typeof hora.hour === "number") {
    return ` · sale ${String(hora.hour).padStart(2, "0")}:${String(hora.minute).padStart(2, "0")}`;
  }
  return "";
}

function renderAiDecisions(data) {
  if (data.configurado) {
    aiFilterEstado.className = "rounded-xl border p-3 text-xs mb-2 bg-green-50 border-green-200 text-green-800";
    aiFilterEstado.textContent = "✅ Activo. Revisa cada frase nueva antes de que el bot responda.";
  } else {
    aiFilterEstado.className = "rounded-xl border p-3 text-xs mb-2 bg-amber-50 border-amber-200 text-amber-800";
    aiFilterEstado.textContent =
      "⏸️ Apagado (falta la llave ANTHROPIC_API_KEY). El bot funciona igual que siempre, solo con las palabras clave.";
  }

  aiDecisionList.innerHTML = "";
  const decisiones = data.decisiones || [];
  const rojas = decisiones.filter((d) => !d.esPedido);
  const verdes = decisiones.filter((d) => d.esPedido);

  // Resumen en el botón plegado: lo que importa es cuántas frenó.
  aiDecisionResumen.textContent = rojas.length
    ? `${decisiones.length} · ${rojas.length} en rojo`
    : `${decisiones.length}`;
  aiDecisionResumen.className = `shrink-0 text-xs font-bold ${rojas.length ? "text-brand-red" : "text-slate-400"}`;
  aiDecisionChevron.className = `fa-solid fa-chevron-${aiDecisionAbierta ? "up" : "down"} text-[9px] text-slate-400 shrink-0 ml-auto`;
  aiDecisionPanel.classList.toggle("hidden", !aiDecisionAbierta);

  aiDecisionEmpty.classList.toggle("hidden", decisiones.length > 0);

  // Las rojas siempre; las verdes solo si las pides.
  const visibles = aiDecisionVerTodas ? [...rojas, ...verdes] : rojas;
  aiDecisionVerTodasBtn.classList.toggle("hidden", verdes.length === 0);
  aiDecisionVerTodasBtn.textContent = aiDecisionVerTodas
    ? "Ocultar las que sí responde"
    : `Ver las ${verdes.length} que sí responde`;

  visibles.forEach((d) => {
    const fila = document.createElement("div");
    fila.className = `flex items-center gap-2 rounded-xl border px-3 py-2 ${
      d.esPedido ? "bg-green-50 border-green-200" : "bg-rose-50 border-rose-200"
    }`;

    const texto = document.createElement("div");
    texto.className = "flex-1 min-w-0";
    const frase = document.createElement("p");
    frase.className = "text-xs text-slate-700 truncate";
    frase.textContent = d.texto || d.clave;
    frase.title = d.texto || d.clave;
    const veredicto = document.createElement("p");
    veredicto.className = `text-[11px] ${d.esPedido ? "text-green-700" : "text-rose-700"}`;
    const motivo = !d.esPedido && d.caso ? data.motivos?.[d.caso] : null;
    veredicto.textContent =
      (d.esPedido ? "Sí es pedido — responde" : "No es pedido — no responde") +
      (motivo ? ` (${motivo})` : "") +
      textoHoraAprendida(d.hora) +
      (d.groupId ? ` · solo en ${nombreDeGrupo(d.groupId)}` : "") +
      (d.manual ? " · corregido por ti" : "");
    texto.appendChild(frase);
    texto.appendChild(veredicto);
    fila.appendChild(texto);

    // Dar vuelta el veredicto: queda como corrección manual, así la IA no
    // lo vuelve a mirar nunca más.
    const voltear = document.createElement("button");
    voltear.className = "shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 text-slate-600 active:scale-90 transition-all";
    voltear.textContent = d.esPedido ? "No es pedido" : "Sí es pedido";
    voltear.addEventListener("click", async () => {
      voltear.disabled = true;
      try {
        const res = await fetch("/api/ai-decisions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clave: d.clave, texto: d.texto || d.clave, esPedido: !d.esPedido }),
        });
        const r = await res.json();
        if (res.ok) {
          aiDecisionUltima = { ...data, decisiones: r.decisiones };
          renderAiDecisions(aiDecisionUltima);
        }
      } catch (err) {
        voltear.disabled = false;
      }
    });
    fila.appendChild(voltear);

    // Olvidar: la próxima vez que llegue esa frase se vuelve a consultar.
    const borrar = document.createElement("button");
    borrar.className = "shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-brand-red active:scale-90 transition-all";
    borrar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    borrar.title = "Olvidar esta frase";
    borrar.addEventListener("click", async () => {
      borrar.disabled = true;
      try {
        const res = await fetch("/api/ai-decisions/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clave: d.clave }),
        });
        const r = await res.json();
        if (res.ok) {
          aiDecisionUltima = { ...data, decisiones: r.decisiones };
          renderAiDecisions(aiDecisionUltima);
        }
      } catch (err) {
        borrar.disabled = false;
      }
    });
    fila.appendChild(borrar);

    aiDecisionList.appendChild(fila);
  });
}

let aiDecisionUltima = null;

async function fetchAiDecisions() {
  try {
    const res = await fetch("/api/ai-decisions");
    aiDecisionUltima = await res.json();
    renderAiDecisions(aiDecisionUltima);
  } catch (err) {
    console.error("No se pudo obtener el filtro inteligente:", err);
  }
}

aiDecisionToggleBtn.addEventListener("click", () => {
  aiDecisionAbierta = !aiDecisionAbierta;
  if (aiDecisionUltima) renderAiDecisions(aiDecisionUltima);
});

aiDecisionVerTodasBtn.addEventListener("click", () => {
  aiDecisionVerTodas = !aiDecisionVerTodas;
  if (aiDecisionUltima) renderAiDecisions(aiDecisionUltima);
});

// ---------- Frases enseñadas ----------
// "Esto SÍ / NO es pedido", para todos los locales o solo para uno. La frase
// exacta decide sola y la IA las usa de ejemplo para entender las parecidas.
const aiEjemploTexto = document.getElementById("aiEjemploTexto");
const aiEjemploAlcance = document.getElementById("aiEjemploAlcance");
const aiEjemploSiBtn = document.getElementById("aiEjemploSiBtn");
const aiEjemploNoBtn = document.getElementById("aiEjemploNoBtn");
const aiEjemploMsg = document.getElementById("aiEjemploMsg");
const aiEjemploList = document.getElementById("aiEjemploList");
const aiEjemploEmpty = document.getElementById("aiEjemploEmpty");

function poblarAlcanceEjemplos() {
  const seleccionActual = aiEjemploAlcance.value;
  aiEjemploAlcance.innerHTML = '<option value="">🌎 Todos los locales</option>';
  groupsData.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = `🏪 Solo en ${g.name}`;
    aiEjemploAlcance.appendChild(opt);
  });
  if (seleccionActual) aiEjemploAlcance.value = seleccionActual;
}

function renderAiEjemplos(ejemplos) {
  aiEjemploList.innerHTML = "";
  aiEjemploEmpty.classList.toggle("hidden", ejemplos.length > 0);
  ejemplos.forEach((e) => {
    const fila = document.createElement("div");
    fila.className = `flex items-center gap-2 rounded-xl border px-3 py-2 ${
      e.esPedido ? "bg-green-50 border-green-200" : "bg-rose-50 border-rose-200"
    }`;

    const texto = document.createElement("div");
    texto.className = "flex-1 min-w-0";
    const frase = parrafo(e.texto, "text-xs text-slate-700 truncate");
    frase.title = e.texto;
    texto.appendChild(frase);
    texto.appendChild(
      parrafo(
        (e.esPedido ? "✅ Sí es pedido" : "❌ No es pedido") +
          " · " +
          (e.groupId ? `🏪 Solo en ${nombreDeGrupo(e.groupId, e.grupoNombre)}` : "🌎 Todos los locales"),
        `text-[11px] ${e.esPedido ? "text-green-700" : "text-rose-700"}`
      )
    );
    fila.appendChild(texto);

    const borrar = document.createElement("button");
    borrar.className =
      "shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-brand-red active:scale-90 transition-all";
    borrar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    borrar.title = "Borrar esta frase";
    borrar.addEventListener("click", async () => {
      borrar.disabled = true;
      try {
        const res = await fetch(`/api/ai-ejemplos/${encodeURIComponent(e.id)}/remove`, { method: "POST" });
        const r = await res.json();
        if (res.ok) aplicarEjemplos(r);
        else borrar.disabled = false;
      } catch (err) {
        borrar.disabled = false;
      }
    });
    fila.appendChild(borrar);

    aiEjemploList.appendChild(fila);
  });
}

// Enseñar o borrar también cambia lo aprendido (se olvida lo que podría
// cambiar), así que se repintan las dos listas.
function aplicarEjemplos(r) {
  renderAiEjemplos(r.ejemplos || []);
  if (r.decisiones && aiDecisionUltima) {
    aiDecisionUltima = { ...aiDecisionUltima, decisiones: r.decisiones };
    renderAiDecisions(aiDecisionUltima);
  }
}

async function ensenarFrase({ texto, esPedido, groupId }) {
  const res = await fetch("/api/ai-ejemplos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ texto, esPedido, groupId }),
  });
  const r = await res.json();
  if (!res.ok) throw new Error(r.error || "No se pudo guardar");
  aplicarEjemplos(r);
  return r;
}

function mensajeEnsenado(r) {
  const olvido = r.olvidadas
    ? ` Va a volver a revisar ${r.olvidadas === 1 ? "1 frase que había aprendido" : `${r.olvidadas} frases que había aprendido`}.`
    : "";
  return (r.nuevo ? "Listo, aprendida ✓" : "Listo, actualizada ✓") + olvido;
}

async function ensenarDesdeSeccion(esPedido) {
  const texto = aiEjemploTexto.value.trim();
  if (!texto) {
    aiEjemploMsg.className = "text-[11px] mt-1.5 text-amber-700";
    aiEjemploMsg.textContent = "Escribe la frase que quieres enseñarle.";
    return;
  }
  aiEjemploSiBtn.disabled = true;
  aiEjemploNoBtn.disabled = true;
  try {
    const r = await ensenarFrase({ texto, esPedido, groupId: aiEjemploAlcance.value || null });
    aiEjemploTexto.value = "";
    aiEjemploMsg.className = "text-[11px] mt-1.5 text-green-700";
    aiEjemploMsg.textContent = mensajeEnsenado(r);
  } catch (err) {
    aiEjemploMsg.className = "text-[11px] mt-1.5 text-rose-700";
    aiEjemploMsg.textContent = err.message;
  }
  aiEjemploSiBtn.disabled = false;
  aiEjemploNoBtn.disabled = false;
}

aiEjemploSiBtn.addEventListener("click", () => ensenarDesdeSeccion(true));
aiEjemploNoBtn.addEventListener("click", () => ensenarDesdeSeccion(false));

async function fetchAiEjemplos() {
  try {
    const res = await fetch("/api/ai-ejemplos");
    const r = await res.json();
    renderAiEjemplos(r.ejemplos || []);
  } catch (err) {
    console.error("No se pudieron obtener las frases enseñadas:", err);
  }
}

// ---------- Respaldo de la configuración ----------
// La descarga es un <a href="/api/backup" download>, no hace falta JS.
// Acá va solo la restauración, que sí necesita confirmación: primero se
// lee el archivo y se muestra qué trae, y recién ahí se pisa lo actual.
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
      `· ${r.grupos} grupos con sector asignado\n` +
      `· ${r.numerosIgnorados} números ignorados\n` +
      `· ${r.mensajesProgramados} mensajes programados\n` +
      `· ${r.archivos} archivos de configuración` +
      (r.imagenes ? `\n· ${r.imagenes} fotos` : "");
    backupPendiente = contenido;
    backupPreview.classList.remove("hidden");
  } catch (err) {
    mostrarEstadoBackup("Ese archivo no es un respaldo válido.", true);
  }
});

backupRestoreBtn.addEventListener("click", async () => {
  if (!backupPendiente) return;
  if (!confirm("Esto REEMPLAZA tu configuración actual por la del respaldo. ¿Seguro?")) return;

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

// ---------- Categorías de Opciones (ahora directas desde el menú ☰) ----------
// Cada categoría carga sus propios datos recién cuando se abre. Las funciones
// ya existen todas; esto solo cambia desde dónde y cuándo se llaman.
// ---------- Leer en voz alta (ver vozPedidos.js) ----------
const categoryVozPanel = document.getElementById("categoryVoz");
const vozConectados = document.getElementById("vozConectados");
const vozVincularBtn = document.getElementById("vozVincularBtn");
const vozProbarBtn = document.getElementById("vozProbarBtn");
const vozStatus = document.getElementById("vozStatus");
const vozUrlInput = document.getElementById("vozUrlInput");
const vozLlaveInput = document.getElementById("vozLlaveInput");
const vozLlaveNuevaBtn = document.getElementById("vozLlaveNuevaBtn");
const vozPalabrasList = document.getElementById("vozPalabrasList");
const vozPalabraInput = document.getElementById("vozPalabraInput");
const vozAgregarBtn = document.getElementById("vozAgregarBtn");
const vozPalabrasStatus = document.getElementById("vozPalabrasStatus");
const vozUltimosList = document.getElementById("vozUltimosList");
const vozGruposList = document.getElementById("vozGruposList");
const vozGruposCount = document.getElementById("vozGruposCount");
let vozTimer = null;

function vozHora(ms) {
  return new Date(ms).toLocaleTimeString("es-PE", { hour: "numeric", minute: "2-digit", timeZone: "America/Lima" });
}

function vozMostrarEstado(el, texto, ok) {
  el.textContent = texto;
  el.className = "text-xs mt-2 " + (ok ? "text-brand-green" : "text-brand-red");
}

function renderVozPalabras(palabras) {
  vozPalabrasList.innerHTML = "";
  if (!palabras.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Sin palabras: de los números ignorados no se lee nada.";
    vozPalabrasList.appendChild(p);
    return;
  }
  palabras.forEach((palabra) => {
    const chip = document.createElement("span");
    chip.className = "inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-full pl-3 pr-1 py-1 text-sm text-slate-700";
    chip.textContent = palabra;
    const quitar = document.createElement("button");
    quitar.className = "w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100";
    quitar.setAttribute("aria-label", `Quitar ${palabra}`);
    quitar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    quitar.addEventListener("click", () => cambiarVozPalabra("quitar", palabra));
    chip.appendChild(quitar);
    vozPalabrasList.appendChild(chip);
  });
}

function renderVoz(data) {
  // Conectados
  const conectados = data.conectados || [];
  vozConectados.innerHTML = "";
  if (conectados.length) {
    conectados.forEach((c) => {
      const p = document.createElement("p");
      p.className = "text-brand-green font-semibold";
      p.textContent = `✅ ${c.dispositivo} conectado desde las ${vozHora(c.desdeMs)}`;
      vozConectados.appendChild(p);
    });
  } else {
    vozConectados.textContent = "Ningún celular escuchando ahora (la app está apagada o todavía no está vinculada).";
  }

  // Vincular
  const url = location.origin;
  vozUrlInput.value = url;
  vozLlaveInput.value = data.token || "";
  vozVincularBtn.href = `vozpedidos://vincular?u=${encodeURIComponent(url)}&t=${encodeURIComponent(data.token || "")}`;

  renderVozPalabras(data.palabras || []);

  // Lo último
  vozUltimosList.innerHTML = "";
  const ultimos = data.ultimos || [];
  if (!ultimos.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Todavía nada desde que arrancó el bot.";
    vozUltimosList.appendChild(p);
  }
  ultimos.forEach((u) => {
    const fila = document.createElement("div");
    fila.className = "flex items-start gap-2 bg-white rounded-lg px-2.5 py-1.5 text-xs border border-slate-100";
    const hora = document.createElement("span");
    hora.className = "shrink-0 text-slate-400";
    hora.textContent = vozHora(u.ms);
    const texto = document.createElement("span");
    texto.className = u.especial ? "text-amber-700" : u.prueba ? "text-slate-400" : "text-slate-700";
    texto.textContent = u.texto;
    fila.appendChild(hora);
    fila.appendChild(texto);
    vozUltimosList.appendChild(fila);
  });

  // Grupos
  const grupos = data.grupos || [];
  vozGruposCount.textContent = `(${grupos.length})`;
  vozGruposList.innerHTML = "";
  if (!grupos.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Ningún grupo en los sectores (o el bot todavía no cargó los grupos).";
    vozGruposList.appendChild(p);
  }
  grupos.forEach((g) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 bg-white rounded-lg px-2.5 py-1.5 text-xs border border-slate-100";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-700 truncate";
    nombre.textContent = g.nombre;
    const sector = document.createElement("span");
    sector.className = "shrink-0 text-slate-400";
    sector.textContent = g.sector;
    fila.appendChild(nombre);
    fila.appendChild(sector);
    vozGruposList.appendChild(fila);
  });
}

async function fetchVoz() {
  try {
    const res = await fetch("/api/voz");
    renderVoz(await res.json());
  } catch (err) {
    console.error("No se pudo cargar Leer en voz alta:", err);
  }
  // Mientras esté abierta, se refresca sola (para ver si el celular está conectado).
  clearInterval(vozTimer);
  vozTimer = setInterval(async () => {
    if (categoryVozPanel.classList.contains("hidden")) {
      clearInterval(vozTimer);
      return;
    }
    try {
      const res = await fetch("/api/voz");
      const data = await res.json();
      if (document.activeElement !== vozPalabraInput) renderVoz(data);
    } catch {}
  }, 5000);
}

async function cambiarVozPalabra(accion, palabra) {
  try {
    const res = await fetch("/api/voz/palabras", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion, palabra }),
    });
    const data = await res.json();
    if (!res.ok) return vozMostrarEstado(vozPalabrasStatus, data.error || "No se pudo guardar", false);
    renderVozPalabras(data.palabras);
    if (accion === "agregar") vozPalabraInput.value = "";
    vozMostrarEstado(vozPalabrasStatus, accion === "agregar" ? `Agregada ✓ "${palabra.trim()}"` : `Quitada ✓ "${palabra}"`, true);
  } catch {
    vozMostrarEstado(vozPalabrasStatus, "No se pudo guardar", false);
  }
}

vozAgregarBtn.addEventListener("click", () => cambiarVozPalabra("agregar", vozPalabraInput.value));
vozPalabraInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") cambiarVozPalabra("agregar", vozPalabraInput.value);
});

vozProbarBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/voz/probar", { method: "POST" });
    const data = await res.json();
    vozMostrarEstado(
      vozStatus,
      data.conectados
        ? "Prueba enviada ✓ Tu celular debería decir: \"Prueba de voz…\""
        : "Prueba enviada, pero ningún celular está escuchando: prende la app.",
      Boolean(data.conectados)
    );
    fetchVoz();
  } catch {
    vozMostrarEstado(vozStatus, "No se pudo mandar la prueba", false);
  }
});

vozLlaveNuevaBtn.addEventListener("click", async () => {
  if (!confirm("¿Cambiar la llave? Los celulares vinculados dejan de leer hasta que los vuelvas a vincular.")) return;
  try {
    const res = await fetch("/api/voz/llave-nueva", { method: "POST" });
    if (!res.ok) throw new Error();
    vozMostrarEstado(vozStatus, "Llave cambiada ✓ Vuelve a vincular la app (botón 2).", true);
    fetchVoz();
  } catch {
    vozMostrarEstado(vozStatus, "No se pudo cambiar la llave", false);
  }
});

document.querySelectorAll(".voz-copiar").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const input = document.getElementById(btn.dataset.copiar);
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      document.execCommand("copy");
    }
    btn.textContent = "Copiado ✓";
    setTimeout(() => (btn.textContent = "Copiar"), 1500);
  });
});

const categoryLoaders = {
  categoryAsistente: () => {
    fetchAsistente();
  },
  categoryKeywords: () => {
    exceptionNumberInput.value = "";
    exceptionKeywordInput.value = "";
    renderSpecialKeywords(); // repinta lo que ya tenías guardado (localStorage)
    fetchKeywords();
    fetchAiDecisions();
    fetchAiEjemplos();
    poblarProbarGrupos();
    poblarAlcanceEjemplos();
    populateExceptionGroupSelect();
    fetchExceptionsOverview();
    fetchAutorizados();
  },
  categoryExcluded: () => {
    fetchExcludedNumbers();
  },
  categoryMedia: () => {
    fetchMediaTriggers();
  },
  categoryGroups: () => {
    populateMoveSelects();
    populateNoRemarcarSelect();
    fetchQuoteConfig();
    fetchSoloAutorizados();
  },
  categoryTiming: () => {
    fetchDelay();
    fetchAlerta();
    fetchTimeWindow();
    renderGroupDelayValueOptions();
    fetchGroupTimeWindows();
    poblarGroupTimeWindowSelect();
    fetchGroupDelays();
  },
  categoryGeneral: () => {
    updatePushStatus();
  },
  categoryVoz: () => {
    fetchVoz();
  },
  categoryBroadcasts: () => {
    resetBroadcastForm();
    fetchBroadcasts();
  },
};

document.querySelectorAll("[id^='openCategory']").forEach((link) => {
  const targetId = link.id.replace("openCategory", "category");
  link.addEventListener("click", (e) => {
    e.preventDefault();
    const target = document.getElementById(targetId);
    if (!target) return;
    closeDrawerFn();
    target.classList.remove("hidden");
    target.classList.add("flex");
    if (categoryLoaders[targetId]) categoryLoaders[targetId]();
  });
});

document.querySelectorAll(".category-close-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const overlay = btn.closest(".fixed");
    if (overlay) {
      overlay.classList.add("hidden");
      overlay.classList.remove("flex");
    }
  });
});

// ---------- Inicialización ----------
// ---------- Calidad de conexión ----------
// Mide 3 pings reales contra el propio servidor (no una simulación): promedio
// de latencia, variación entre ellos (inestabilidad) y cuántos se cayeron o
// tardaron demasiado (proxy de "pérdida de paquetes"). Si el navegador expone
// navigator.connection, se usa el tipo de red como techo adicional.
const connectionDot = document.getElementById("connectionDot");
const connectionScore = document.getElementById("connectionScore");
const CONNECTION_PING_COUNT = 3;
const CONNECTION_PING_TIMEOUT_MS = 3000;

async function pingUnaVez() {
  const inicio = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONNECTION_PING_TIMEOUT_MS);
  try {
    await fetch("/api/ping", { cache: "no-store", signal: controller.signal });
    return performance.now() - inicio;
  } catch (err) {
    return null; // timeout o error de red: cuenta como caída
  } finally {
    clearTimeout(timer);
  }
}

function calcularPuntajeConexion(latencias, fallos, totalPings, effectiveType) {
  const exitosos = latencias.length;
  if (exitosos === 0) return 0;
  const avg = latencias.reduce((a, b) => a + b, 0) / exitosos;
  const variance = latencias.reduce((a, b) => a + (b - avg) ** 2, 0) / exitosos;
  const stdev = Math.sqrt(variance);
  let score = 10 - avg / 60;
  score -= Math.min(stdev / 100, 3);
  const lossRatio = fallos / totalPings;
  score = score * (1 - lossRatio);
  if (effectiveType === "slow-2g") score = Math.min(score, 2);
  else if (effectiveType === "2g") score = Math.min(score, 4);
  else if (effectiveType === "3g") score = Math.min(score, 7);
  return Math.max(0, Math.min(10, score));
}

function pintarConexion(score) {
  // Sin "/ 10": la tarjeta es compacta y el número solo ya se entiende.
  connectionScore.textContent = score.toFixed(1);
  let color;
  if (score >= 7) color = "#22C55E"; // verde: excelente/buena
  else if (score >= 5) color = "#EAB308"; // amarillo: regular
  else if (score >= 3) color = "#F97316"; // naranja: mala
  else color = "#EF4444"; // rojo: muy mala
  connectionDot.style.backgroundColor = color;
  connectionScore.style.color = color;
}

async function medirConexion() {
  const latencias = [];
  let fallos = 0;
  for (let i = 0; i < CONNECTION_PING_COUNT; i++) {
    const ms = await pingUnaVez();
    if (ms === null) fallos++;
    else latencias.push(ms);
  }
  const effectiveType = navigator.connection?.effectiveType;
  const score = calcularPuntajeConexion(latencias, fallos, CONNECTION_PING_COUNT, effectiveType);
  pintarConexion(score);
}

document.addEventListener("DOMContentLoaded", async () => {
  updateBotUI();
  activarBuscadoresDeGrupos();
  await fetchSectors();
  renderSectors();
  pollStatus();
  setInterval(pollStatus, 3000);
  // Refresca la lista de grupos cada rato (solo redibuja si algo cambió).
  setInterval(() => {
    if (isConnected) fetchGroups();
  }, 20000);
  // Refresca qué grupos tienen candado (excepciones) cada rato.
  setInterval(() => {
    if (isConnected) fetchExceptionsForLocks();
  }, 30000);
  // Espera automática (tarjeta principal) + pedidos en espera.
  fetchEsperaAutomatica();
  fetchPendingTimeMatches();
  setInterval(() => {
    if (isConnected) fetchPendingTimeMatches();
  }, 20000);
  // Calidad de conexión (3 pings reales al servidor cada 12s).
  medirConexion();
  setInterval(medirConexion, 12000);
});

// ---------- Frases de un número (para los grupos de solo autorizados) ----------
async function agregarFraseNumero(groupId, number, phrase) {
  try {
    const res = await fetch(`/api/exceptions/${encodeURIComponent(groupId)}/${encodeURIComponent(number)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phrase }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || "No se pudo agregar la frase." };
    return { ok: true };
  } catch {
    return { ok: false, error: "No hay conexión con el bot. Intenta de nuevo." };
  }
}

async function borrarFraseNumero(groupId, number, phrase) {
  await fetch(`/api/exceptions/${encodeURIComponent(groupId)}/${encodeURIComponent(number)}/remove`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phrase }),
  }).catch(() => {});
}

async function cambiarFraseNumero(groupId, number, phrase, active) {
  await fetch(`/api/exceptions/${encodeURIComponent(groupId)}/${encodeURIComponent(number)}/toggle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phrase, active }),
  }).catch(() => {});
}

let soloAutorizadosData = { grupos: [], sinVer: [], nombres: [] };

async function cargarSoloAutorizados() {
  try {
    const res = await fetch("/api/solo-autorizados");
    soloAutorizadosData = await res.json();
  } catch (err) {
    console.error("No se pudo obtener los grupos de solo autorizados:", err);
  }
  return soloAutorizadosData;
}

// Si eligió una keyword especial para un grupo de solo autorizados, se le
// explica y se ofrece ponerla en su número autorizado. true = ya se manejó.
async function redirigirAFraseDeNumero(groupId, groupName, phrase) {
  const datos = await cargarSoloAutorizados();
  const grupo = (datos.grupos || []).find((g) => g.id === groupId);
  if (!grupo) return false;
  const numeros = grupo.numeros || [];
  if (!numeros.length) {
    alert(
      `${groupName} solo le responde a números autorizados, y todavía no tiene ninguno.\n\n` +
        "Agrega el número y su frase en Palabras clave → Números autorizados."
    );
    return true;
  }
  let numero = numeros[0].numero;
  if (numeros.length > 1) {
    const opciones = numeros.map((n, i) => `${i + 1}. ${formatearNumero(n.numero)}`).join("\n");
    const elegido = prompt(`${groupName} solo le responde a sus números autorizados. ¿A cuál le agrego "${phrase}"?\n\n${opciones}\n\nEscribe el número de la lista:`);
    const i = Number(elegido) - 1;
    if (!numeros[i]) return true;
    numero = numeros[i].numero;
  } else if (
    !confirm(
      `${groupName} solo le responde a su número autorizado (${formatearNumero(numero)}): ahí las keywords del grupo no sirven.\n\n` +
        `¿Agrego "${phrase}" como frase de ese número?`
    )
  ) {
    return true;
  }
  const r = await agregarFraseNumero(groupId, numero, phrase);
  alert(r.ok ? `✅ Listo: "${phrase}" quedó como frase de ${formatearNumero(numero)} en ${groupName}.` : r.error);
  fetchAutorizados();
  fetchExceptionsOverview();
  return true;
}

const autorizadosLista = document.getElementById("autorizadosLista");
const autorizadosVacio = document.getElementById("autorizadosVacio");

function elemento(tag, clase, texto) {
  const el = document.createElement(tag);
  if (clase) el.className = clase;
  if (texto !== undefined) el.textContent = texto;
  return el;
}

const CLASE_CAMPO =
  "w-full bg-white rounded-xl px-3 py-2.5 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-400/40";

async function fetchAutorizados() {
  const datos = await cargarSoloAutorizados();
  pintarAutorizados(datos);
}

function pintarAutorizados(datos) {
  autorizadosLista.innerHTML = "";
  const grupos = datos.grupos || [];
  autorizadosVacio.classList.toggle("hidden", grupos.length > 0);
  grupos.forEach((g) => autorizadosLista.appendChild(tarjetaAutorizados(g)));
  (datos.sinVer || []).forEach((nombre) => {
    autorizadosLista.appendChild(
      elemento("p", "text-xs text-amber-700", `⚠️ ${nombre}: el bot no ve ese grupo ahora (¿no está adentro, o le cambiaron el nombre?).`)
    );
  });
}

function tarjetaAutorizados(grupo) {
  const card = elemento("div", "card bg-white space-y-3");
  card.appendChild(elemento("p", "text-sm font-bold text-slate-800", `🔐 ${grupo.name}`));
  const estado = elemento("p", "text-xs");
  const avisar = (texto, error) => {
    estado.textContent = texto;
    estado.className = `text-xs ${error ? "text-brand-red" : "text-brand-green"}`;
  };

  if (!grupo.numeros.length) {
    card.appendChild(
      elemento("p", "text-xs text-amber-700", "⚠️ Este grupo no tiene ningún número autorizado: el bot no le responde a nadie acá.")
    );
  }

  grupo.numeros.forEach(({ numero, frases }) => {
    const bloque = elemento("div", "rounded-xl border border-slate-100 p-3 space-y-2");
    bloque.appendChild(elemento("p", "text-xs font-bold text-slate-600", `📱 ${formatearNumero(numero)}`));

    frases.forEach(({ phrase, active }) => {
      const fila = elemento("div", "flex items-center gap-2");
      fila.appendChild(elemento("span", "flex-1 min-w-0 text-sm text-slate-700 whitespace-pre-line", phrase));
      const onOff = elemento(
        "button",
        `shrink-0 text-[10px] font-bold px-3 py-1 rounded-full ${active ? "bg-brand-green text-white" : "bg-slate-300 text-slate-600"}`,
        active ? "ON" : "OFF"
      );
      onOff.addEventListener("click", async () => {
        await cambiarFraseNumero(grupo.id, numero, phrase, !active);
        fetchAutorizados();
        fetchExceptionsOverview();
      });
      const borrar = elemento("button", "shrink-0 text-sm px-2 py-1 rounded-full hover:bg-slate-100", "🗑️");
      borrar.title = "Borrar esta frase";
      borrar.addEventListener("click", async () => {
        if (!confirm(`¿Borrar la frase "${phrase}"?`)) return;
        await borrarFraseNumero(grupo.id, numero, phrase);
        fetchAutorizados();
        fetchExceptionsOverview();
      });
      fila.append(onOff, borrar);
      bloque.appendChild(fila);
    });

    // Agregar una frase a este número: solo se escribe la frase.
    const nueva = elemento("textarea", CLASE_CAMPO);
    nueva.rows = 2;
    nueva.placeholder = "Frase nueva para este número…";
    const agregar = elemento("button", "w-full rounded-xl px-4 py-2 text-sm font-semibold bg-rose-600 text-white active:scale-95 transition-all", "➕ Agregar frase");
    agregar.addEventListener("click", async () => {
      const frase = nueva.value.trim();
      if (!frase) return avisar("Escribe la frase primero.", true);
      const r = await agregarFraseNumero(grupo.id, numero, frase);
      if (!r.ok) return avisar(r.error, true);
      await fetchAutorizados();
      fetchExceptionsOverview();
    });

    // Probar: ¿el bot respondería si este número escribe esto?
    const prueba = elemento("textarea", CLASE_CAMPO);
    prueba.rows = 2;
    prueba.placeholder = "Pega un mensaje para probar si el bot respondería…";
    const resultado = elemento("p", "text-xs");
    const probar = elemento("button", "w-full rounded-xl px-4 py-2 text-sm font-semibold bg-violet-600 text-white active:scale-95 transition-all", "🧪 Probar");
    probar.addEventListener("click", async () => {
      const texto = prueba.value.trim();
      if (!texto) return;
      try {
        const res = await fetch("/api/probar-frase", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texto, groupId: grupo.id, numero }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "No se pudo probar.");
        resultado.textContent = data.detecta
          ? `✅ Sí respondería (coincide con "${data.keyword || "su frase"}").`
          : `❌ No respondería. ${data.motivo?.texto || ""}`;
        resultado.className = `text-xs ${data.detecta ? "text-brand-green" : "text-brand-red"}`;
      } catch (err) {
        resultado.textContent = err.message;
        resultado.className = "text-xs text-brand-red";
      }
    });

    bloque.append(nueva, agregar, prueba, probar, resultado);
    card.appendChild(bloque);
  });

  // Otro número autorizado (con su primera frase).
  const detalles = elemento("details", "");
  detalles.appendChild(elemento("summary", "text-xs font-bold text-rose-600 cursor-pointer", "+ Agregar otro número autorizado"));
  const caja = elemento("div", "mt-2 space-y-2");
  const numeroInput = elemento("input", CLASE_CAMPO);
  numeroInput.type = "tel";
  numeroInput.inputMode = "numeric";
  numeroInput.placeholder = "Número (ej: 930 475 931)";
  const fraseInput = elemento("textarea", CLASE_CAMPO);
  fraseInput.rows = 2;
  fraseInput.placeholder = "Su primera frase…";
  const agregarNumero = elemento("button", "w-full rounded-xl px-4 py-2 text-sm font-semibold bg-rose-600 text-white active:scale-95 transition-all", "Agregar número");
  agregarNumero.addEventListener("click", async () => {
    const numero = numeroInput.value.trim();
    const frase = fraseInput.value.trim();
    if (!numero || !frase) return avisar("Escribe el número y su primera frase.", true);
    const r = await agregarFraseNumero(grupo.id, numero, frase);
    if (!r.ok) return avisar(r.error, true);
    await fetchAutorizados();
    fetchExceptionsOverview();
  });
  caja.append(numeroInput, fraseInput, agregarNumero);
  detalles.appendChild(caja);
  if (!grupo.numeros.length) detalles.open = true;
  card.append(detalles, estado);
  return card;
}

// ---------- Grupos y sectores: qué grupos son "solo autorizados" ----------
const soloAutorizadosLista = document.getElementById("soloAutorizadosLista");
const soloAutorizadosSelect = document.getElementById("soloAutorizadosSelect");
const soloAutorizadosAgregarBtn = document.getElementById("soloAutorizadosAgregarBtn");
const soloAutorizadosEstado = document.getElementById("soloAutorizadosEstado");

function avisoSoloAutorizados(texto, error) {
  soloAutorizadosEstado.textContent = texto;
  soloAutorizadosEstado.className = `text-xs mt-2 ${error ? "text-brand-red" : "text-brand-green"}`;
}

async function fetchSoloAutorizados() {
  const datos = await cargarSoloAutorizados();
  pintarSoloAutorizados(datos);
}

function pintarSoloAutorizados(datos) {
  soloAutorizadosLista.innerHTML = "";
  const marcados = [
    ...(datos.grupos || []).map((g) => ({ id: g.id, nombre: g.name })),
    ...(datos.sinVer || []).map((n) => ({ id: null, nombre: n })),
  ];
  if (!marcados.length) soloAutorizadosLista.appendChild(elemento("p", "text-xs text-slate-400", "Ningún grupo todavía."));
  marcados.forEach(({ id, nombre }) => {
    const chip = elemento("span", "inline-flex items-center gap-2 bg-rose-50 text-rose-700 text-xs font-semibold rounded-full pl-3 pr-1 py-1");
    chip.appendChild(elemento("span", "", nombre));
    const quitar = elemento("button", "w-6 h-6 rounded-full hover:bg-rose-100", "✕");
    quitar.title = "Quitar";
    quitar.addEventListener("click", async () => {
      if (!confirm(`¿Quitar ${nombre}? El bot vuelve a responderle a cualquiera en ese grupo (menos a los ignorados).`)) return;
      await cambiarSoloAutorizados({ groupId: id, nombre, activo: false });
    });
    chip.appendChild(quitar);
    soloAutorizadosLista.appendChild(chip);
  });

  const actual = soloAutorizadosSelect.value;
  const ya = new Set((datos.grupos || []).map((g) => g.id));
  soloAutorizadosSelect.innerHTML = '<option value="">— Selecciona un grupo —</option>';
  groupsData
    .filter((g) => !ya.has(g.id))
    .forEach((g) => {
      const opt = elemento("option", "", g.name);
      opt.value = g.id;
      soloAutorizadosSelect.appendChild(opt);
    });
  if (actual) soloAutorizadosSelect.value = actual;
}

async function cambiarSoloAutorizados(cuerpo) {
  try {
    const res = await fetch("/api/solo-autorizados", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "No se pudo guardar.");
    soloAutorizadosData = data;
    pintarSoloAutorizados(data);
    avisoSoloAutorizados(cuerpo.activo ? `✅ ${cuerpo.nombre} ahora es solo autorizados.` : `✅ ${cuerpo.nombre} volvió a ser normal.`);
    return data;
  } catch (err) {
    avisoSoloAutorizados(err.message, true);
    return null;
  }
}

soloAutorizadosAgregarBtn.addEventListener("click", async () => {
  const groupId = soloAutorizadosSelect.value;
  if (!groupId) return avisoSoloAutorizados("Primero elige un grupo.", true);
  const nombre = soloAutorizadosSelect.options[soloAutorizadosSelect.selectedIndex]?.textContent || "";
  if (
    !confirm(
      `${nombre} va a ser solo autorizados: el bot NO le va a responder a nadie ahí, salvo a los números que agregues con sus frases.\n\n¿Seguimos?`
    )
  )
    return;
  const data = await cambiarSoloAutorizados({ groupId, nombre, activo: true });
  const grupo = data?.grupos?.find((g) => g.id === groupId);
  if (grupo && !grupo.numeros.length) {
    avisoSoloAutorizados(`✅ Listo. Ahora agrega su número autorizado en Palabras clave → Números autorizados (si no, no responde a nadie).`);
  }
});

// ---------- Buscador en las listas de grupos ----------
// Son más de 70 grupos: arriba de cada lista se escribe una parte del nombre
// y solo quedan esos. Si el que estaba elegido no calza, se elige el primero
// que sí calza (así no hace falta ni abrir la lista).
function normalizarBusqueda(t) {
  return String(t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function ponerBuscador(select) {
  if (!select || select.dataset.buscador) return;
  select.dataset.buscador = "1";
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "🔍 Buscar grupo…";
  input.className =
    "w-full bg-slate-50 rounded-xl px-3 py-2 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-300 mb-1.5";
  // Si el select está dentro de una fila (flex), el buscador va arriba de la fila.
  const ancla = select.parentElement?.classList.contains("flex") ? select.parentElement : select;
  ancla.parentElement.insertBefore(input, ancla);

  const aplicar = () => {
    const q = normalizarBusqueda(input.value);
    let primero = null;
    [...select.options].forEach((opt) => {
      if (!opt.value) return; // "— Selecciona un grupo —" queda siempre
      const calza = !q || normalizarBusqueda(opt.textContent).includes(q);
      opt.hidden = !calza;
      opt.disabled = !calza;
      if (calza && !primero) primero = opt;
    });
    const elegido = select.options[select.selectedIndex];
    if (q && primero && (!elegido || !elegido.value || elegido.hidden)) {
      select.value = primero.value;
      select.dispatchEvent(new Event("change"));
    }
  };
  input.addEventListener("input", aplicar);
  // Las listas se vuelven a llenar seguido: el filtro se reaplica solo.
  new MutationObserver(() => {
    if (input.value) aplicar();
  }).observe(select, { childList: true });
}

[
  "probarGrupoSelect",
  "specialGroupSelect",
  "exceptionGroupSelect",
  "moveGroupSelect",
  "noRemarcarGroupSelect",
  "soloAutorizadosSelect",
  "quoteGroupSelect",
  "groupTimeWindowSelect",
  "groupDelayGroupSelect",
].forEach((id) => ponerBuscador(document.getElementById(id)));

// ---------- Resumen del día ----------
const resumenLink = document.getElementById("resumenLink");
const resumenOverlay = document.getElementById("resumenOverlay");
const closeResumen = document.getElementById("closeResumen");
const resumenFecha = document.getElementById("resumenFecha");
const resumenTotal = document.getElementById("resumenTotal");
const resumenLista = document.getElementById("resumenLista");
const resumenVacio = document.getElementById("resumenVacio");

function nombreFecha(fecha, hoy) {
  const ayer = new Date(Date.parse(`${hoy}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const [a, m, d] = fecha.split("-");
  const dia = new Date(Date.UTC(+a, +m - 1, +d, 12)).toLocaleDateString("es-PE", {
    weekday: "long",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  if (fecha === hoy) return `Hoy · ${dia}`;
  if (fecha === ayer) return `Ayer · ${dia}`;
  return dia.charAt(0).toUpperCase() + dia.slice(1);
}

async function fetchResumen(fecha) {
  try {
    const res = await fetch(`/api/resumen-dia${fecha ? `?fecha=${encodeURIComponent(fecha)}` : ""}`);
    pintarResumen(await res.json());
  } catch (err) {
    console.error("No se pudo obtener el resumen:", err);
  }
}

function pintarResumen(r) {
  resumenFecha.innerHTML = "";
  (r.fechas || [r.fecha]).forEach((f) => {
    const opt = elemento("option", "", nombreFecha(f, r.hoy));
    opt.value = f;
    resumenFecha.appendChild(opt);
  });
  resumenFecha.value = r.fecha;
  resumenTotal.textContent = r.total || 0;
  resumenLista.innerHTML = "";
  resumenVacio.classList.toggle("hidden", (r.total || 0) > 0);
  (r.sectores || []).forEach((s) => {
    const card = elemento("div", "card bg-white space-y-1.5");
    const titulo = elemento("div", "flex items-center justify-between");
    titulo.append(elemento("span", "text-sm font-bold text-slate-800", s.label), elemento("span", "text-sm font-bold text-brand-green", String(s.total)));
    card.appendChild(titulo);
    s.grupos.forEach((g) => {
      const fila = elemento("div", "flex items-center justify-between gap-2");
      fila.append(elemento("span", "text-sm text-slate-600 min-w-0 truncate", g.nombre), elemento("span", "text-sm text-slate-800 font-semibold", String(g.n)));
      card.appendChild(fila);
    });
    resumenLista.appendChild(card);
  });
}

resumenLink.addEventListener("click", (e) => {
  e.preventDefault();
  closeDrawerFn();
  resumenOverlay.classList.remove("hidden");
  resumenOverlay.classList.add("flex");
  fetchResumen();
});
resumenFecha.addEventListener("change", () => fetchResumen(resumenFecha.value));
closeResumen.addEventListener("click", () => {
  resumenOverlay.classList.add("hidden");
  resumenOverlay.classList.remove("flex");
});

// ---------- Mi asistente: aprender de ti + ubicación ----------
const asistenteAprenderBtn = document.getElementById("asistenteAprenderBtn");
const asistenteAprenderEstado = document.getElementById("asistenteAprenderEstado");
const asistenteUbicacionEstado = document.getElementById("asistenteUbicacionEstado");
const asistenteMapaEl = document.getElementById("asistenteMapa");
const asistenteRecorridoFecha = document.getElementById("asistenteRecorridoFecha");
const asistenteConclusiones = document.getElementById("asistenteConclusiones");
const asistenteConclusionesVacio = document.getElementById("asistenteConclusionesVacio");
let asistenteData = null;

function haceCuanto(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "recién";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} días`;
}

async function fetchAsistente() {
  try {
    const res = await fetch("/api/asistente");
    asistenteData = await res.json();
  } catch (err) {
    console.error("No se pudo obtener el asistente:", err);
    return;
  }
  pintarAsistente();
  fetchRecorrido();
}

function pintarAsistente() {
  const d = asistenteData || {};
  asistenteAprenderBtn.textContent = d.aprender ? "Apagar" : "Prender";
  asistenteAprenderBtn.className = `btn-capsule shrink-0 !py-1.5 !px-4 text-xs ${d.aprender ? "bg-brand-green text-white" : "bg-slate-300 text-slate-700"}`;
  asistenteAprenderEstado.textContent = d.aprender
    ? `Aprendiendo desde el ${new Date(d.desdeMs).toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "America/Lima" })} · ${d.anotados} cosas anotadas.`
    : d.anotados
      ? `Apagado: no anota nada (guarda lo de antes: ${d.anotados} cosas).`
      : "Apagado: no anota nada.";

  const u = d.ultimaUbicacion;
  asistenteUbicacionEstado.textContent = u
    ? `Última ubicación: ${haceCuanto(u.ms)}${Date.now() - u.ms > 15 * 60000 ? " (¿se apagó en el celular?)" : ""}.`
    : "Todavía no llega ninguna ubicación. Prende 📍 Compartir mi ubicación en la app del celular.";

  asistenteConclusiones.innerHTML = "";
  const lista = d.conclusiones || [];
  asistenteConclusionesVacio.classList.toggle("hidden", lista.length > 0);
  asistenteConclusionesVacio.textContent = d.aprender
    ? "Todavía no saqué conclusiones: sigue trabajando normal unos días y vuelve a mirar."
    : "Prende 🧠 Aprender de mí para que empiece a aprender.";
  lista.forEach((c) => {
    const card = elemento("div", `card bg-white flex items-start gap-3 ${c.estado === "ok" ? "border border-brand-green/40" : ""}`);
    card.appendChild(elemento("span", "text-xl leading-none", c.icono));
    const cuerpo = elemento("div", "flex-1 min-w-0");
    cuerpo.appendChild(elemento("p", "text-sm text-slate-700", c.texto));
    const pie = elemento("p", "text-[11px] text-slate-400 mt-1", `Lo vi ${c.veces} ${c.veces === 1 ? "vez" : "veces"}${c.estado === "ok" ? " · ✓ confirmado por ti" : ""}`);
    cuerpo.appendChild(pie);
    if (c.lugar) {
      const ver = elemento("button", "text-[11px] font-semibold text-brand-green mt-1", "Ver en el mapa");
      ver.addEventListener("click", () => {
        asistenteMapaEl.scrollIntoView({ behavior: "smooth", block: "center" });
        if (mapaAsistente) mapaAsistente.setView([c.lugar.lat, c.lugar.lng], 17);
      });
      cuerpo.appendChild(ver);
    }
    card.appendChild(cuerpo);
    const botones = elemento("div", "flex flex-col gap-1 shrink-0");
    const si = elemento("button", `w-8 h-8 rounded-full text-sm ${c.estado === "ok" ? "bg-brand-green text-white" : "bg-slate-100"}`, "✓");
    si.title = "Es correcto";
    si.addEventListener("click", () => revisarConclusion(c.id, c.estado === "ok" ? null : "ok"));
    const no = elemento("button", "w-8 h-8 rounded-full text-sm bg-slate-100", "✗");
    no.title = "No es así";
    no.addEventListener("click", () => revisarConclusion(c.id, "no"));
    botones.append(si, no);
    card.appendChild(botones);
    asistenteConclusiones.appendChild(card);
  });
}

async function revisarConclusion(id, estado) {
  try {
    const res = await fetch("/api/asistente/revisar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, estado }),
    });
    const data = await res.json();
    if (asistenteData) asistenteData.conclusiones = data.conclusiones || [];
    pintarAsistente();
    pintarMarcadoresAprendidos();
  } catch (err) {
    console.error("No se pudo guardar:", err);
  }
}

asistenteAprenderBtn.addEventListener("click", async () => {
  const prender = !asistenteData?.aprender;
  if (
    prender &&
    !confirm("Voy a empezar a anotar cuándo prendes y apagas el bot, qué pedidos marca y, si compartes tu ubicación, por dónde andas.\n\nNo prende ni apaga nada solo. ¿Empiezo?")
  )
    return;
  await fetch("/api/asistente/aprender", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ activo: prender }),
  }).catch(() => {});
  fetchAsistente();
});

document.getElementById("asistenteBorrarAprendidoBtn").addEventListener("click", async () => {
  if (!confirm("¿Borrar todo lo que aprendió? Empieza de cero (tus ubicaciones no se tocan).")) return;
  await fetch("/api/asistente/borrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ que: "aprendido" }) });
  fetchAsistente();
});

document.getElementById("asistenteBorrarUbicacionesBtn").addEventListener("click", async () => {
  if (!confirm("¿Borrar todas tus ubicaciones guardadas? No se puede deshacer.")) return;
  await fetch("/api/asistente/borrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ que: "ubicaciones" }) });
  fetchAsistente();
});

// ---------- El mapa (Leaflet + OpenStreetMap, se carga solo al abrir) ----------
let mapaAsistente = null;
let capaRecorrido = null;
let capaAprendidos = null;
let leafletCargando = null;

function cargarLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletCargando) return leafletCargando;
  leafletCargando = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "/vendor/leaflet/leaflet.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = "/vendor/leaflet/leaflet.js";
    js.onload = resolve;
    js.onerror = () => {
      leafletCargando = null;
      reject(new Error("No se pudo cargar el mapa."));
    };
    document.head.appendChild(js);
  });
  return leafletCargando;
}

async function asegurarMapa() {
  await cargarLeaflet();
  if (mapaAsistente) {
    setTimeout(() => mapaAsistente.invalidateSize(), 50);
    return;
  }
  mapaAsistente = L.map(asistenteMapaEl, { zoomControl: true }).setView([-14.0678, -75.7286], 14); // Ica
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap",
  }).addTo(mapaAsistente);
  capaRecorrido = L.layerGroup().addTo(mapaAsistente);
  capaAprendidos = L.layerGroup().addTo(mapaAsistente);
  setTimeout(() => mapaAsistente.invalidateSize(), 50);
}

function pintarMarcadoresAprendidos() {
  if (!capaAprendidos) return;
  capaAprendidos.clearLayers();
  (asistenteData?.conclusiones || [])
    .filter((c) => c.lugar)
    .forEach((c) => {
      L.marker([c.lugar.lat, c.lugar.lng], {
        icon: L.divIcon({ className: "", html: `<div style="font-size:22px;line-height:22px">${c.icono}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
      })
        .bindPopup(c.texto)
        .addTo(capaAprendidos);
    });
}

async function fetchRecorrido(fecha) {
  let r;
  try {
    const res = await fetch(`/api/asistente/recorrido${fecha ? `?fecha=${encodeURIComponent(fecha)}` : ""}`);
    r = await res.json();
  } catch (err) {
    console.error("No se pudo obtener el recorrido:", err);
    return;
  }
  asistenteRecorridoFecha.innerHTML = "";
  (r.fechas || [r.fecha]).forEach((f) => {
    const opt = elemento("option", "", `Recorrido · ${nombreFecha(f, r.hoy)}`);
    opt.value = f;
    asistenteRecorridoFecha.appendChild(opt);
  });
  asistenteRecorridoFecha.value = r.fecha;

  try {
    await asegurarMapa();
  } catch (err) {
    asistenteMapaEl.innerHTML = `<p class="p-4 text-xs text-slate-500">${err.message}</p>`;
    return;
  }
  capaRecorrido.clearLayers();
  pintarMarcadoresAprendidos();
  const puntos = (r.puntos || []).map((p) => [p.lat, p.lng]);
  if (puntos.length > 1) L.polyline(puntos, { color: "#16A34A", weight: 4, opacity: 0.8 }).addTo(capaRecorrido);
  const u = r.fecha === r.hoy && asistenteData?.ultimaUbicacion;
  const fin = u ? [u.lat, u.lng] : puntos[puntos.length - 1];
  if (fin) {
    L.circleMarker(fin, { radius: 9, color: "#fff", weight: 3, fillColor: "#2563EB", fillOpacity: 1 })
      .bindPopup(u ? `Estás aquí (${haceCuanto(u.ms)})` : "Último punto del día")
      .addTo(capaRecorrido);
  }
  if (puntos.length > 1) mapaAsistente.fitBounds(L.latLngBounds(puntos).pad(0.15));
  else if (fin) mapaAsistente.setView(fin, 16);
}

asistenteRecorridoFecha.addEventListener("change", () => fetchRecorrido(asistenteRecorridoFecha.value));
