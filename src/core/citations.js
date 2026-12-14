// Generador de citas y referencias APA 7 y MLA 9.
// Es lógica determinista (sin IA): el modelo decide CUÁNDO pedir una cita,
// pero el formato lo produce este código para que sea reproducible y verificable.

const TIPOS = ['articulo', 'libro', 'capitulo', 'tesis', 'informe', 'web', 'otro'];

/** Autor = { apellido, nombre } */
function iniciales(nombre = '') {
  return nombre
    .split(/\s+/)
    .filter(Boolean)
    .map((p) =>
      p
        .split('-')
        .map((s) => s[0].toUpperCase() + '.')
        .join('-')
    )
    .join(' ');
}

const conectores = {
  es: { y: 'y', etAl: 'et al.', sf: 's. f.', ed: 'ed.', vol: 'vol.', num: 'n.º', pp: 'pp.', tesis: 'Tesis', acceso: 'Recuperado de' },
  en: { y: 'and', etAl: 'et al.', sf: 'n.d.', ed: 'ed.', vol: 'vol.', num: 'no.', pp: 'pp.', tesis: 'Thesis', acceso: 'Retrieved from' },
};

// Un "segmento" es texto plano o texto en cursiva. Así producimos texto plano,
// markdown y HTML desde la misma estructura sin reescribir el formato tres veces.
const t = (s) => ({ s });
const i = (s) => ({ s, it: true });

function render(segs, modo) {
  return segs
    .filter((x) => x.s !== '' && x.s != null)
    .map((x) => {
      if (!x.it) return x.s;
      if (modo === 'markdown') return `*${x.s}*`;
      if (modo === 'html') return `<i>${escapeHtml(x.s)}</i>`;
      return x.s;
    })
    .join('');
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function limpiarPunto(s) {
  return s.replace(/[.\s]+$/, '');
}

/** APA: un título que ya termina en ? o ! no lleva punto después. */
const puntoTras = (s) => (/[?!]$/.test(s) ? ' ' : '. ');
/** MLA: el título entre comillas lleva punto dentro de las comillas, salvo que ya termine en ? o !. */
const tituloMLA = (s) => `"${limpiarPunto(s)}${/[?!]$/.test(limpiarPunto(s)) ? '' : '.'}" `;

function doiUrl(doc) {
  if (doc.doi) return `https://doi.org/${doc.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')}`;
  return doc.url || '';
}

function paginas(doc, sep = '–') {
  if (!doc.paginas) return '';
  return String(doc.paginas).replace(/\s*[-–—]\s*/, sep);
}

// ---------------------------------------------------------------- APA 7
function autoresAPA(autores, c) {
  const fmt = autores.map((a) => (a.nombre ? `${a.apellido}, ${iniciales(a.nombre)}` : a.apellido));
  if (fmt.length === 0) return '';
  if (fmt.length === 1) return fmt[0];
  if (fmt.length <= 20) {
    // APA en inglés usa "&"; en español se usa "y". Siempre va coma antes del conector (no verificado contra el manual oficial en español).
    const ult = fmt[fmt.length - 1];
    const union = c.y === 'and' ? '&' : 'y';
    return fmt.slice(0, -1).join(', ') + `, ${union} ` + ult;
  }
  return fmt.slice(0, 19).join(', ') + ', ... ' + fmt[fmt.length - 1];
}

function apa(doc, idioma) {
  const c = conectores[idioma];
  const autores = autoresAPA(doc.autores, c);
  const anio = doc.anio ? String(doc.anio) : c.sf;
  const sinAutor = !autores;
  const titulo = limpiarPunto(doc.titulo);
  let tituloSegs; // título (con su formato) tal como va en la referencia
  let resto = []; // lo que va después del título

  switch (doc.tipo) {
    case 'articulo': {
      tituloSegs = [t(titulo + puntoTras(titulo))];
      if (doc.fuente) resto.push(i(doc.fuente));
      if (doc.volumen) resto.push(t(', '), i(String(doc.volumen)));
      if (doc.numero) resto.push(t(`(${doc.numero})`));
      if (doc.paginas) resto.push(t(`, ${paginas(doc)}`));
      resto.push(t('.'));
      break;
    }
    case 'libro': {
      tituloSegs = [i(titulo)];
      if (doc.edicion) tituloSegs.push(t(` (${doc.edicion} ${c.ed})`));
      tituloSegs.push(t('. '));
      if (doc.fuente) resto.push(t(limpiarPunto(doc.fuente) + '.'));
      break;
    }
    case 'capitulo': {
      tituloSegs = [t(titulo + puntoTras(titulo))];
      if (doc.fuente) resto.push(t(idioma === 'es' ? 'En ' : 'In '), i(limpiarPunto(doc.fuente)));
      if (doc.paginas) resto.push(t(` (${c.pp} ${paginas(doc)})`));
      resto.push(t('.'));
      break;
    }
    case 'tesis': {
      tituloSegs = [i(titulo)];
      const detalle = `${c.tesis}${doc.nivel ? ' de ' + doc.nivel : ''}${doc.fuente ? ', ' + limpiarPunto(doc.fuente) : ''}`;
      tituloSegs.push(t(` [${detalle}]. `));
      break;
    }
    default: {
      tituloSegs = [i(titulo), t('. ')];
      if (doc.fuente) resto.push(t(limpiarPunto(doc.fuente) + '.'));
    }
  }

  const segs = [];
  if (sinAutor) {
    // APA: sin autor, el título pasa a la posición del autor y luego va la fecha.
    segs.push(...tituloSegs, t(`(${anio}). `), ...resto);
  } else {
    segs.push(t(autores.endsWith('.') ? autores + ' ' : autores + '. '), t(`(${anio}). `), ...tituloSegs, ...resto);
  }
  const url = doiUrl(doc);
  return { segs: url ? segs.concat([t(' '), t(url)]) : segs, sinAutor };
}

function apaEnTexto(doc, idioma) {
  const c = conectores[idioma];
  const as = doc.autores;
  const anio = doc.anio ? String(doc.anio) : c.sf;
  let quien;
  if (as.length === 0) quien = `"${limpiarPunto(doc.titulo).split(/\s+/).slice(0, 4).join(' ')}…"`;
  else if (as.length === 1) quien = as[0].apellido;
  else if (as.length === 2) quien = `${as[0].apellido} ${idioma === 'es' ? 'y' : '&'} ${as[1].apellido}`;
  else quien = `${as[0].apellido} ${c.etAl}`;
  return { parentetica: `(${quien}, ${anio})`, narrativa: `${quien} (${anio})` };
}

// ---------------------------------------------------------------- MLA 9
function autoresMLA(autores, c) {
  if (autores.length === 0) return '';
  const primero = autores[0].nombre ? `${autores[0].apellido}, ${autores[0].nombre}` : autores[0].apellido;
  if (autores.length === 1) return primero;
  if (autores.length === 2) {
    const s = autores[1];
    const segundo = s.nombre ? `${s.nombre} ${s.apellido}` : s.apellido;
    return `${primero}, ${c.y} ${segundo}`;
  }
  return `${primero}, ${c.etAl}`;
}

function mla(doc, idioma) {
  const c = conectores[idioma];
  const autores = autoresMLA(doc.autores, c);
  const segs = [];
  if (autores) segs.push(t(autores.endsWith('.') ? autores + ' ' : autores + '. '));
  const url = doiUrl(doc);
  const anio = doc.anio ? String(doc.anio) : '';

  switch (doc.tipo) {
    case 'articulo': {
      segs.push(t(tituloMLA(doc.titulo)));
      const partes = [];
      if (doc.volumen) partes.push(`${c.vol} ${doc.volumen}`);
      if (doc.numero) partes.push(`${c.num} ${doc.numero}`);
      if (anio) partes.push(anio);
      if (doc.paginas) partes.push(`${c.pp} ${paginas(doc, '-')}`);
      if (doc.fuente) {
        segs.push(i(limpiarPunto(doc.fuente)));
        segs.push(t(partes.length ? ', ' + partes.join(', ') : ''));
      } else segs.push(t(partes.join(', ')));
      segs.push(t('.'));
      break;
    }
    case 'libro': {
      segs.push(i(limpiarPunto(doc.titulo)));
      segs.push(t('. '));
      const p = [];
      if (doc.edicion) p.push(`${doc.edicion} ${c.ed}`);
      if (doc.fuente) p.push(limpiarPunto(doc.fuente));
      if (anio) p.push(anio);
      segs.push(t(p.join(', ') + '.'));
      break;
    }
    case 'capitulo': {
      segs.push(t(tituloMLA(doc.titulo)));
      if (doc.fuente) segs.push(i(limpiarPunto(doc.fuente)));
      const p = [];
      if (anio) p.push(anio);
      if (doc.paginas) p.push(`${c.pp} ${paginas(doc, '-')}`);
      segs.push(t((doc.fuente && p.length ? ', ' : '') + p.join(', ') + '.'));
      break;
    }
    case 'tesis': {
      segs.push(i(limpiarPunto(doc.titulo)));
      segs.push(t('. '));
      if (anio) segs.push(t(anio + '. '));
      segs.push(t(`${doc.fuente ? limpiarPunto(doc.fuente) + ', ' : ''}${idioma === 'es' ? 'tesis' : 'thesis'}.`));
      break;
    }
    default: {
      segs.push(i(limpiarPunto(doc.titulo)));
      segs.push(t('. '));
      const p = [];
      if (doc.fuente) p.push(limpiarPunto(doc.fuente));
      if (anio) p.push(anio);
      segs.push(t(p.join(', ') + (p.length ? '.' : '')));
    }
  }
  if (!autores) {
    // sin autor, MLA empieza con el título: ya lo hace el switch
  }
  return { segs: url ? segs.concat([t(' '), t(url.replace(/^https?:\/\//, 'https://') + '.')]) : segs };
}

function mlaEnTexto(doc, idioma) {
  const c = conectores[idioma];
  const as = doc.autores;
  let quien;
  if (as.length === 0) quien = `"${limpiarPunto(doc.titulo).split(/\s+/).slice(0, 3).join(' ')}"`;
  else if (as.length === 1) quien = as[0].apellido;
  else if (as.length === 2) quien = `${as[0].apellido} ${c.y} ${as[1].apellido}`;
  else quien = `${as[0].apellido} ${c.etAl}`;
  return { parentetica: `(${quien})`, narrativa: quien };
}

// ---------------------------------------------------------------- API pública
/**
 * @param {object} doc  documento ya normalizado (autores: [{apellido,nombre}])
 * @param {'apa'|'mla'} estilo
 * @param {'es'|'en'} idioma  idioma de los conectores (y, et al., n.º / no.)
 */
export function citar(doc, estilo = 'apa', idioma = 'es') {
  if (!TIPOS.includes(doc.tipo)) doc = { ...doc, tipo: 'otro' };
  const r = estilo === 'mla' ? mla(doc, idioma) : apa(doc, idioma);
  const enTexto = estilo === 'mla' ? mlaEnTexto(doc, idioma) : apaEnTexto(doc, idioma);
  const advertencias = verificarCompletitud(doc, estilo);
  return {
    estilo: estilo.toUpperCase(),
    referencia: render(r.segs, 'plain').replace(/\s+/g, ' ').trim(),
    referencia_markdown: render(r.segs, 'markdown').replace(/\s+/g, ' ').trim(),
    referencia_html: render(r.segs, 'html').replace(/\s+/g, ' ').trim(),
    en_texto: enTexto,
    advertencias,
  };
}

/** Apellido del primer autor (o título) para ordenar bibliografías. */
export function claveOrden(doc) {
  const base = doc.autores?.[0]?.apellido || doc.titulo || '';
  return base.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function bibliografia(docs, estilo = 'apa', idioma = 'es') {
  return [...docs]
    .sort((a, b) => claveOrden(a).localeCompare(claveOrden(b), 'es') || (a.anio || 0) - (b.anio || 0))
    .map((d) => ({ id: d.id, ...citar(d, estilo, idioma) }));
}

/** Avisa de datos que faltan para que la cita sea correcta, en vez de inventarlos. */
export function verificarCompletitud(doc, estilo) {
  const f = [];
  if (!doc.autores?.length) f.push('Sin autor: la referencia comienza por el título.');
  if (!doc.anio) f.push('Sin año: se usa "s. f." (sin fecha).');
  if (doc.tipo === 'articulo') {
    if (!doc.fuente) f.push('Falta el nombre de la revista.');
    if (!doc.doi && !doc.url) f.push('Falta DOI o URL.');
    // Los repositorios de preprints (arXiv, SSRN, bioRxiv…) no tienen volumen: no es un dato faltante.
    const preprint = /\b(arxiv|ssrn|biorxiv|medrxiv|preprints?)\b/i.test(doc.fuente || '');
    if (estilo === 'apa' && !doc.volumen && !preprint) f.push('Falta el volumen.');
  }
  if ((doc.tipo === 'libro' || doc.tipo === 'tesis') && !doc.fuente) {
    f.push(doc.tipo === 'libro' ? 'Falta la editorial.' : 'Falta la institución.');
  }
  return f;
}

export { TIPOS };
