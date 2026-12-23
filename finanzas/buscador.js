// El buscador de MORA: el mismo en el panel (Registros, Mis cuentas,
// Deudas, Buscar en todo) y en WhatsApp ("buscar 50"). Entiende:
//   - un número: "50" trae primero los de S/ 50 y después los más
//     parecidos (50.10, 49.90, 51…), hasta ±20%; el resto queda en "más
//     lejanos". También los que tienen ese número en la descripción;
//   - palabras con errores de dedo, sin tildes ni mayúsculas: "gasolna"
//     encuentra "gasolina", "bumangesa" encuentra "Bumanguesa";
//   - palabras y número juntos: "ana 50";
//   - rangos: "40-60", "40 a 60", "más de 100", "menos de 20", ">100";
//   - fechas: "hoy", "ayer", "lunes", "15/12", "diciembre".
// Sirve en el navegador (window.Buscador) y en Node (require).
(function (raiz) {
  "use strict";

  const MARGEN = 0.2; // ±20%
  const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const DIAS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
  const RELLENO = new Set(["de", "del", "a", "al", "el", "la", "los", "las", "y", "en", "con", "por", "para", "s/", "s", "soles", "sol", "un", "una"]);

  function normalizar(t) {
    return String(t || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function aNumero(t) {
    const n = Number(String(t).replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  // "2026-12-23" en hora de Perú.
  function hoyPeru() {
    return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function sumarDias(fecha, dias) {
    const d = new Date(`${fecha}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
  }

  function ultimoDiaDelMes(anio, mes) {
    return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  }

  // ---------- Leer lo que escribió ----------
  function interpretar(q, opciones = {}) {
    const hoy = opciones.hoy || hoyPeru();
    let texto = normalizar(q);
    const c = { numero: null, min: null, max: null, palabras: [], desde: null, hasta: null, textoFecha: null };

    // Rangos (primero, porque llevan números).
    let m;
    if ((m = texto.match(/(\d+(?:[.,]\d+)?)\s*(?:-|a|hasta)\s*(\d+(?:[.,]\d+)?)(?![\d/])/)) && !/\d\/\d/.test(m[0])) {
      const a = aNumero(m[1]);
      const b = aNumero(m[2]);
      c.min = Math.min(a, b);
      c.max = Math.max(a, b);
      texto = texto.replace(m[0], " ");
    } else if ((m = texto.match(/(?:mas de|mayor(?:es)? (?:a|de|que)|>=?)\s*s?\/?\s*(\d+(?:[.,]\d+)?)/))) {
      c.min = aNumero(m[1]);
      texto = texto.replace(m[0], " ");
    } else if ((m = texto.match(/(?:menos de|menor(?:es)? (?:a|de|que)|<=?)\s*s?\/?\s*(\d+(?:[.,]\d+)?)/))) {
      c.max = aNumero(m[1]);
      texto = texto.replace(m[0], " ");
    }

    // Fechas.
    if ((m = texto.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) {
      const dia = Number(m[1]);
      const mes = Number(m[2]);
      let anio = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(hoy.slice(0, 4));
      let f = `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
      if (!m[3] && f > hoy) f = `${anio - 1}${f.slice(4)}`;
      c.desde = c.hasta = f;
      c.textoFecha = m[0];
      texto = texto.replace(m[0], " ");
    } else if (/\banteayer\b/.test(texto)) {
      c.desde = c.hasta = sumarDias(hoy, -2);
      c.textoFecha = "anteayer";
      texto = texto.replace(/\banteayer\b/, " ");
    } else if (/\bayer\b/.test(texto)) {
      c.desde = c.hasta = sumarDias(hoy, -1);
      c.textoFecha = "ayer";
      texto = texto.replace(/\bayer\b/, " ");
    } else if (/\bhoy\b/.test(texto)) {
      c.desde = c.hasta = hoy;
      c.textoFecha = "hoy";
      texto = texto.replace(/\bhoy\b/, " ");
    } else {
      const dia = DIAS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(texto));
      if (dia >= 0) {
        const hoyDia = new Date(`${hoy}T12:00:00Z`).getUTCDay();
        const f = sumarDias(hoy, -((hoyDia - dia + 7) % 7));
        c.desde = c.hasta = f;
        c.textoFecha = DIAS[dia];
        texto = texto.replace(new RegExp(`\\b${DIAS[dia]}\\b`), " ");
      } else {
        const mes = MESES.findIndex((n) => new RegExp(`\\b${n}\\b`).test(texto) || (n === "septiembre" && /\bsetiembre\b/.test(texto)));
        if (mes >= 0) {
          let anio = Number(hoy.slice(0, 4));
          if (mes + 1 > Number(hoy.slice(5, 7))) anio -= 1;
          const mm = String(mes + 1).padStart(2, "0");
          c.desde = `${anio}-${mm}-01`;
          c.hasta = `${anio}-${mm}-${String(ultimoDiaDelMes(anio, mes + 1)).padStart(2, "0")}`;
          c.textoFecha = MESES[mes];
          texto = texto.replace(new RegExp(`\\b(${MESES[mes]}|setiembre)\\b`), " ");
        }
      }
    }

    // El primer número que queda es el monto; el resto, palabras.
    for (const parte of texto.split(" ").filter(Boolean)) {
      const limpio = parte.replace(/^s\/\.?/, "");
      if (c.numero === null && c.min === null && c.max === null && /^\d+(?:[.,]\d+)?$/.test(limpio)) {
        c.numero = aNumero(limpio);
        c.textoNumero = limpio.replace(",", ".");
        continue;
      }
      if (!RELLENO.has(parte)) c.palabras.push(parte);
    }
    c.vacio = c.numero === null && c.min === null && c.max === null && !c.palabras.length && !c.desde;
    return c;
  }

  // ---------- Parecido de palabras ----------
  function distancia(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const fila = [i];
      for (let j = 1; j <= b.length; j++) {
        fila[j] = Math.min(prev[j] + 1, fila[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = fila;
    }
    return prev[b.length];
  }

  // Palabras cortas ("ana") solo al comienzo de una palabra: si no, "ana"
  // encontraba "Ganancia". Desde 4 letras, en cualquier parte y con errores.
  function palabraCoincide(palabra, textoNorm, palabrasTexto) {
    if (palabrasTexto.some((w) => w.startsWith(palabra))) return true;
    if (palabra.length < 4) return false;
    if (textoNorm.includes(palabra)) return true;
    const tope = palabra.length >= 7 ? 2 : 1;
    return palabrasTexto.some(
      (w) => distancia(palabra, w) <= tope || (w.length > palabra.length && distancia(palabra, w.slice(0, palabra.length)) <= 1)
    );
  }

  // ---------- Buscar ----------
  // leer(item) -> { texto, monto, fecha ("YYYY-MM-DD"), hora }
  function buscar(items, q, opciones = {}) {
    const leer = opciones.leer || ((x) => x);
    const margen = opciones.margen ?? MARGEN;
    const c = interpretar(q, opciones);
    const lista = (items || []).map((item) => ({ item, d: leer(item) || {} }));
    const porFecha = (a, b) => String(b.d.fecha || "").localeCompare(String(a.d.fecha || "")) || String(b.d.hora || "").localeCompare(String(a.d.hora || ""));

    if (c.vacio) {
      return { consulta: c, cercanos: lista.sort(porFecha).map((x) => ({ item: x.item })), lejanos: [], porCercania: false };
    }

    const pasan = lista.filter(({ d }) => {
      if (c.desde && (!d.fecha || d.fecha < c.desde || d.fecha > c.hasta)) return false;
      const monto = Number(d.monto);
      if (c.min !== null && !(monto >= c.min)) return false;
      if (c.max !== null && !(monto <= c.max)) return false;
      if (c.palabras.length) {
        const t = normalizar(d.texto);
        const ws = t.split(/[^a-z0-9ñ]+/).filter(Boolean);
        if (!c.palabras.every((p) => palabraCoincide(p, t, ws))) return false;
      }
      return true;
    });

    if (c.numero === null) {
      return { consulta: c, cercanos: pasan.sort(porFecha).map((x) => ({ item: x.item })), lejanos: [], porCercania: false };
    }

    const n = c.numero;
    const tolerancia = Math.max(Math.abs(n) * margen, 0.5);
    const enTexto = new RegExp(`(^|[^\\d.,])${c.textoNumero.replace(".", "[.,]")}([^\\d]|$)`);
    const conDif = pasan.map((x) => {
      const monto = Number(x.d.monto);
      const dif = Number.isFinite(monto) ? Math.round((monto - n) * 100) / 100 : null;
      const porTexto = enTexto.test(normalizar(x.d.texto));
      return { ...x, dif, porTexto };
    });
    const clave = (x) => (x.dif !== null && Math.abs(x.dif) <= tolerancia ? Math.abs(x.dif) : tolerancia + 1);
    const ordenar = (a, b) => clave(a) - clave(b) || porFecha(a, b);
    const cercanos = conDif.filter((x) => (x.dif !== null && Math.abs(x.dif) <= tolerancia) || x.porTexto).sort(ordenar);
    const lejanos = conDif
      .filter((x) => !cercanos.includes(x) && x.dif !== null)
      .sort((a, b) => Math.abs(a.dif) - Math.abs(b.dif) || porFecha(a, b));
    const salida = (x) => ({ item: x.item, dif: x.dif, exacto: x.dif === 0, porTexto: x.porTexto && !(x.dif !== null && Math.abs(x.dif) <= tolerancia) });
    return { consulta: c, cercanos: cercanos.map(salida), lejanos: lejanos.map(salida), porCercania: true, tolerancia };
  }

  // "+S/ 0.10", "−S/ 1.50", "exacto"
  function textoDiferencia(dif) {
    if (dif === null || dif === undefined) return "";
    if (dif === 0) return "exacto";
    return `${dif > 0 ? "+" : "−"}S/ ${Math.abs(dif).toFixed(2)}`;
  }

  // Cuánto suman los encontrados, separado por tipo si hay de los dos.
  function totales(resultados, leer = (x) => x) {
    const t = { cantidad: resultados.length, ganancias: 0, gastos: 0, otros: 0 };
    for (const r of resultados) {
      const d = leer(r.item || r) || {};
      const monto = Number(d.monto) || 0;
      if (d.tipo === "ganancia" || d.tipo === "entrada") t.ganancias += monto;
      else if (d.tipo === "gasto" || d.tipo === "salida") t.gastos += monto;
      else t.otros += monto;
    }
    for (const k of ["ganancias", "gastos", "otros"]) t[k] = Math.round(t[k] * 100) / 100;
    return t;
  }

  const api = { interpretar, buscar, normalizar, distancia, textoDiferencia, totales, hoyPeru, MARGEN };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.Buscador = api;
})(typeof window !== "undefined" ? window : this);
