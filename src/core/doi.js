// Completa metadatos a partir de un DOI usando APIs abiertas: Crossref (primero) y OpenAlex (respaldo).
// El formato de las respuestas sigue la documentación pública de ambas APIs; NO se ha probado contra los
// servicios reales desde el entorno de desarrollo (solo contra un servidor simulado en las pruebas).

const TIMEOUT_MS = 10000;

const BASE = {
  crossref: () => process.env.GESTOR_DOI_CROSSREF_BASE || 'https://api.crossref.org',
  openalex: () => process.env.GESTOR_DOI_OPENALEX_BASE || 'https://api.openalex.org',
};

const TIPOS_CROSSREF = {
  'journal-article': 'articulo',
  'proceedings-article': 'articulo',
  'posted-content': 'articulo',
  book: 'libro',
  monograph: 'libro',
  'edited-book': 'libro',
  'book-chapter': 'capitulo',
  dissertation: 'tesis',
};

function rutaDoi(doi) {
  const segs = doi.split('/');
  if (segs.some((s) => s === '.' || s === '..')) throw new Error('DOI inválido.');
  return segs.map(encodeURIComponent).join('/');
}

async function pedirJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const mailto = process.env.CROSSREF_MAILTO ? { 'User-Agent': `gestor-tesis (mailto:${process.env.CROSSREF_MAILTO})` } : { 'User-Agent': 'gestor-tesis' };
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json', ...mailto } });
    if (r.status === 404) return { noEncontrado: true };
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { json: await r.json() };
  } finally {
    clearTimeout(t);
  }
}

const limpiarJats = (s) =>
  String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\s*(abstract|resumen)\s*[:.]?\s*/i, '')
    .trim();

export function normalizarCrossref(m) {
  const anio = m.issued?.['date-parts']?.[0]?.[0] ?? m.published?.['date-parts']?.[0]?.[0] ?? m['published-print']?.['date-parts']?.[0]?.[0] ?? m['published-online']?.['date-parts']?.[0]?.[0];
  return {
    titulo: Array.isArray(m.title) ? m.title[0] : m.title,
    autores: (m.author || []).filter((a) => a.family || a.name).map((a) => ({ apellido: a.family || a.name, ...(a.given ? { nombre: a.given } : {}) })),
    anio: Number.isInteger(anio) ? anio : undefined,
    tipo: TIPOS_CROSSREF[m.type] || 'articulo',
    fuente: Array.isArray(m['container-title']) ? m['container-title'][0] : m['container-title'] || m.publisher,
    volumen: m.volume,
    numero: m.issue,
    paginas: m.page,
    resumen: m.abstract ? limpiarJats(m.abstract) : undefined,
    url: m.URL,
    idioma: m.language === 'es' || m.language === 'en' ? m.language : undefined,
  };
}

export function normalizarOpenAlex(w) {
  const partir = (n) => {
    const partes = String(n || '').trim().split(/\s+/);
    if (partes.length < 2) return { apellido: partes[0] || '' };
    return { apellido: partes.slice(-1)[0], nombre: partes.slice(0, -1).join(' ') };
  };
  const b = w.biblio || {};
  const pags = b.first_page ? (b.last_page && b.last_page !== b.first_page ? `${b.first_page}-${b.last_page}` : b.first_page) : undefined;
  let resumen;
  if (w.abstract_inverted_index) {
    const pos = [];
    for (const [pal, idxs] of Object.entries(w.abstract_inverted_index)) for (const i of idxs) pos[i] = pal;
    resumen = pos.filter(Boolean).join(' ');
  }
  return {
    titulo: w.title || w.display_name,
    autores: (w.authorships || []).map((a) => partir(a.author?.display_name)).filter((a) => a.apellido),
    anio: Number.isInteger(w.publication_year) ? w.publication_year : undefined,
    tipo: w.type === 'book' ? 'libro' : w.type === 'dissertation' ? 'tesis' : w.type === 'book-chapter' ? 'capitulo' : 'articulo',
    fuente: w.primary_location?.source?.display_name,
    volumen: b.volume || undefined,
    numero: b.issue || undefined,
    paginas: pags,
    resumen,
    url: w.doi,
    idioma: w.language === 'es' || w.language === 'en' ? w.language : undefined,
  };
}

/**
 * Consulta un DOI. Devuelve { fuente, metadatos } o lanza un Error con un mensaje claro.
 * Prueba Crossref y, si no responde o no lo tiene, OpenAlex.
 */
export async function consultarDoi(doi) {
  const ruta = rutaDoi(doi);
  const errores = [];
  const intentos = [
    ['crossref', async () => {
      const r = await pedirJson(`${BASE.crossref()}/works/${ruta}`);
      return r.noEncontrado ? null : normalizarCrossref(r.json.message || {});
    }],
    ['openalex', async () => {
      const r = await pedirJson(`${BASE.openalex()}/works/doi:${ruta}`);
      return r.noEncontrado ? null : normalizarOpenAlex(r.json);
    }],
  ];
  let noEncontrados = 0;
  for (const [nombre, f] of intentos) {
    try {
      const m = await f();
      if (m?.titulo) return { fuente: nombre, metadatos: limpiar(m) };
      noEncontrados += m === null ? 1 : 0;
    } catch (e) {
      errores.push(`${nombre}: ${e.name === 'AbortError' ? 'tiempo de espera agotado' : e.message}`);
    }
  }
  if (noEncontrados === intentos.length) throw new Error(`El DOI ${doi} no existe en Crossref ni en OpenAlex. Verifica que esté bien escrito.`);
  throw new Error(`No se pudo consultar el DOI ${doi} (${errores.join('; ') || 'sin datos'}). Revisa la conexión a internet e inténtalo de nuevo.`);
}

function limpiar(m) {
  const o = {};
  for (const [k, v] of Object.entries(m)) if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) o[k] = v;
  return o;
}
