// "Buscar en todo": un número o una palabra en todas las secciones a la vez
// (Registros, Mis cuentas, Me deben, Custodia y Faltantes), con el mismo
// buscador del panel (buscador.js). Lo usa el panel (Buscar en todo) y el
// bot ("buscar 50" en el grupo).
const Buscador = require("./buscador");
const cashbox = require("./cashbox");
const cuentasMovil = require("./cuentasMovil");
const debts = require("./debts");
const custodias = require("./custodias");
const shortfalls = require("./shortfalls");

const TIPOS_REGISTRO = { ganancia: "Ganancia", gasto: "Gasto", caja: "Conteo de caja" };

// Cada sección: de dónde salen sus filas y cómo se leen. Una fila es
// { fecha, hora, monto, texto, signo, detalle } para mostrar igual en todos lados.
function secciones() {
  return [
    {
      id: "registros",
      nombre: "Registros",
      icono: "📒",
      filas: () =>
        cashbox.getMovimientos().map((m) => ({
          fecha: m.fecha,
          hora: m.hora,
          monto: Number(m.monto) || 0,
          texto: m.descripcion || TIPOS_REGISTRO[m.tipo] || "",
          tipo: m.tipo,
          signo: m.tipo === "gasto" ? "-" : m.tipo === "ganancia" ? "+" : "",
          detalle: TIPOS_REGISTRO[m.tipo] || m.tipo,
          buscable: `${m.descripcion || ""} ${TIPOS_REGISTRO[m.tipo] || ""}`,
        })),
    },
    {
      id: "cuentas",
      nombre: "Mis cuentas",
      icono: "💳",
      filas: () => {
        const e = cuentasMovil.estado();
        const nombres = new Map((e.cuentas || []).map((c) => [c.id, c.nombre]));
        return (cuentasMovil.todosLosMovimientos() || []).map((m) => ({
          fecha: m.fecha,
          hora: m.hora,
          monto: Math.abs(Number(m.monto) || 0),
          texto: m.descripcion || (m.tipo === "entrada" ? "Entrada" : m.tipo === "salida" ? "Salida" : "Ajuste"),
          tipo: m.tipo,
          signo: m.tipo === "entrada" ? "+" : m.tipo === "salida" ? "-" : "",
          detalle: nombres.get(m.cuentaId) || "",
          buscable: `${m.descripcion || ""} ${nombres.get(m.cuentaId) || ""} ${m.app || ""}`,
        }));
      },
    },
    {
      id: "deudas",
      nombre: "Me deben",
      icono: "🤝",
      filas: () =>
        debts.getDeudas().flatMap((d) =>
          (debts.getMovimientos(d.label) || []).map((m) => ({
            fecha: m.fecha,
            hora: m.hora,
            monto: Number(m.monto) || 0,
            texto: `${d.label}${m.descripcion ? ` · ${m.descripcion}` : ""}`,
            tipo: m.tipo,
            signo: m.tipo === "pago" ? "-" : "+",
            detalle: m.tipo === "pago" ? "pagó" : "debe",
            buscable: `${d.label} ${m.descripcion || ""} ${m.tipo === "pago" ? "pago pagó" : "debe"}`,
          }))
        ),
    },
    {
      id: "custodia",
      nombre: "Custodia",
      icono: "🛡️",
      filas: () =>
        custodias.getPersonas().flatMap((p) =>
          (custodias.getMovimientos(p.clave) || []).map((m) => ({
            fecha: m.fecha,
            hora: m.hora,
            monto: Number(m.monto) || 0,
            texto: `${p.label}${m.descripcion ? ` · ${m.descripcion}` : ""}`,
            tipo: m.tipo,
            signo: m.tipo === "gasto" ? "-" : "+",
            detalle: m.tipo === "gasto" ? "gastó" : "guardó",
            buscable: `${p.label} ${m.descripcion || ""} ${m.tipo === "gasto" ? "gasto" : "guardo"}`,
          }))
        ),
    },
    {
      id: "faltantes",
      nombre: "Faltantes",
      icono: "⚠️",
      filas: () =>
        shortfalls.getMovimientos().map((m) => ({
          fecha: m.fecha,
          hora: m.hora,
          monto: Number(m.monto) || 0,
          texto: m.descripcion || "Faltante",
          tipo: "faltante",
          signo: "-",
          detalle: "faltante",
          buscable: `${m.descripcion || ""} faltante`,
        })),
    },
  ];
}

const leer = (f) => ({ texto: f.buscable, monto: f.monto, fecha: f.fecha, hora: f.hora, tipo: f.tipo });

// q: lo que escribió. porSeccion: cuántos por sección como mucho.
function buscarEnTodo(q, { porSeccion = 8, solo = null } = {}) {
  const consulta = Buscador.interpretar(q);
  const resultado = { consulta, secciones: [] };
  if (consulta.vacio) return resultado;
  const conLejanos = [];
  for (const s of secciones()) {
    if (solo && s.id !== solo) continue;
    let filas = [];
    try {
      filas = s.filas();
    } catch (err) {
      console.error(`Buscar en todo: no pude leer ${s.nombre}:`, err.message);
      continue;
    }
    const r = Buscador.buscar(filas, q, { leer });
    // Si no hay ninguno parecido, los más cercanos igual sirven, pero solo
    // si en ninguna sección hay parecidos (ver abajo).
    const lista = r.cercanos.length ? r.cercanos : r.lejanos;
    if (!lista.length) continue;
    (r.cercanos.length ? resultado.secciones : conLejanos).push({
      id: s.id,
      nombre: s.nombre,
      icono: s.icono,
      total: r.cercanos.length,
      soloLejanos: !r.cercanos.length,
      totales: Buscador.totales(r.cercanos, leer),
      resultados: lista.slice(0, porSeccion).map((x) => {
        const { buscable, ...fila } = x.item;
        return { ...fila, dif: x.dif ?? null, exacto: Boolean(x.exacto), porTexto: Boolean(x.porTexto) };
      }),
    });
  }
  if (!resultado.secciones.length) resultado.secciones = conLejanos;
  return resultado;
}

function ddmm(fecha) {
  const m = String(fecha || "").match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[2]}/${m[1]}` : String(fecha || "");
}

function soles(n) {
  return `S/ ${Number(n || 0).toFixed(2).replace(/\.00$/, "")}`;
}

// "buscar 50" en el grupo: los 5 más parecidos de Registros, y si hay algo
// en otras secciones, cuántos y el mejor de cada una.
function respuestaWhatsApp(q) {
  const texto = String(q || "").trim();
  if (!texto) return 'Escribe qué buscar: "buscar 50", "buscar ana", "buscar gasolina ayer".';
  const r = buscarEnTodo(texto, { porSeccion: 5 });
  if (!r.secciones.length) return `🔍 No encontré nada con "${texto}".`;
  const lineas = [`🔍 *${texto}*`];
  const fila = (f) => {
    const dif = f.dif === null || f.exacto || f.porTexto ? "" : ` (${Buscador.textoDiferencia(f.dif)})`;
    return `• ${ddmm(f.fecha)} · ${f.signo}${soles(f.monto)} · ${f.texto}${dif}`;
  };
  const registros = r.secciones.find((s) => s.id === "registros");
  if (registros) {
    lineas.push("", registros.soloLejanos ? "📒 Registros (no hay iguales, los más cercanos):" : "📒 Registros:");
    registros.resultados.forEach((f) => lineas.push(fila(f)));
  }
  for (const s of r.secciones.filter((x) => x.id !== "registros")) {
    lineas.push("", `${s.icono} ${s.nombre}${s.total > 1 ? ` (${s.total})` : ""}:`);
    s.resultados.slice(0, 2).forEach((f) => lineas.push(fila(f)));
  }
  lineas.push("", "Más en el panel → Buscar en todo.");
  return lineas.join("\n");
}

module.exports = { buscarEnTodo, respuestaWhatsApp };
