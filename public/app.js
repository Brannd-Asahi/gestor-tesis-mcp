// Interfaz (capa 1). No accede a datos: todo pasa por la API del backend, que a su vez usa el cliente MCP.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(url, opts = {}) {
  const esForm = opts.body instanceof FormData;
  const init = { ...opts, headers: esForm ? {} : { 'content-type': 'application/json', ...(opts.headers || {}) } };
  if (opts.body && !esForm && typeof opts.body !== 'string') init.body = JSON.stringify(opts.body);
  const r = await fetch(url, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
function aviso(msg, mal = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'ver' + (mal ? ' mal' : '');
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => (t.className = ''), 3500);
}
const fmtAutores = (as) => (as || []).map((a) => (a.nombre ? `${a.apellido}, ${a.nombre}` : a.apellido)).join('; ');
const parseAutores = (txt) => txt.split(/;|\n/).map((s) => s.trim()).filter(Boolean).map((s) => {
  const [apellido, ...r] = s.split(',');
  return { apellido: apellido.trim(), ...(r.join(',').trim() ? { nombre: r.join(',').trim() } : {}) };
});
const marcar = (s) => esc(s).replace(/«(.*?)»/g, '<b>$1</b>');
const ESTADOS = { por_leer: 'Por leer', leyendo: 'Leyendo', leido: 'Leído' };

// ---------------------------------------------------------------- navegación
const vistas = ['inicio', 'biblioteca', 'citas', 'asistente', 'lab'];
function ir(v) {
  vistas.forEach((x) => ($(`#v-${x}`).hidden = x !== v));
  $$('.nav button').forEach((b) => b.classList.toggle('activa', b.dataset.vista === v));
  if (v === 'inicio') cargarPanorama();
  if (v === 'biblioteca') cargarBiblioteca();
  if (v === 'citas') cargarSeleccionCitas();
  if (v === 'lab') cargarLab();
  location.hash = v;
}
$$('.nav button').forEach((b) => b.addEventListener('click', () => ir(b.dataset.vista)));

// ---------------------------------------------------------------- estado / riel MCP
let salud = null;
async function cargarSalud() {
  try {
    salud = await api('/api/health');
    const el = $('#estado');
    el.className = 'estado ' + (salud.mcp.conectado ? 'ok' : 'mal');
    el.textContent = salud.mcp.conectado ? `Servidor MCP conectado · ${salud.mcp.tools} tools` : 'Servidor MCP desconectado';
    if (!cargarSalud.hecho) { // primera carga: preselecciona el mejor modelo disponible
      cargarSalud.hecho = true;
      const mejor = salud.proveedores.claude ? 'claude' : salud.proveedores.gemini ? 'gemini' : 'simulado';
      $('#a-prov').value = mejor;
    }
    actualizarAvisoModelo();
  } catch {
    $('#estado').className = 'estado mal';
    $('#estado').textContent = 'Sin conexión con el backend';
  }
}
const rielLista = $('#riel-lista');
const entradas = new Map();
function pintarEvento(e) {
  let li = entradas.get(e.id);
  if (!li) {
    li = document.createElement('li');
    entradas.set(e.id, li);
    rielLista.prepend(li);
    while (rielLista.children.length > 60) rielLista.lastChild.remove();
  }
  const hora = new Date(e.ts || Date.now()).toLocaleTimeString('es-CO', { hour12: false });
  if (e.fase === 'inicio') {
    li.className = 'cur';
    li.innerHTML = `<div class="n">${esc(e.tipo === 'resource' ? 'resource ' : '')}${esc(e.name)}</div><div class="d">${esc(e.origen)} · ${hora}</div>`;
  } else {
    li.className = e.ok ? '' : 'mal';
    const prev = li.querySelector('.n')?.textContent || e.name;
    li.innerHTML = `<div class="n">${esc(prev)}</div><div class="d">${esc(e.origen)} · ${e.ms} ms · ${e.ok ? 'ok' : 'error'}</div>`;
    li.title = e.resumen || '';
  }
}
function conectarEventos() {
  fetch('/api/mcp/log').then((r) => r.json()).then((l) => l.forEach(pintarEvento));
  const es = new EventSource('/api/mcp/events');
  es.onmessage = (m) => pintarEvento(JSON.parse(m.data));
}
$('#riel-limpiar').addEventListener('click', () => { rielLista.innerHTML = ''; entradas.clear(); });

// ---------------------------------------------------------------- inicio: búsqueda + panorama
let temasCache = [];
async function cargarPanorama() {
  const est = await api('/api/stats').catch(() => null);
  if (!est) return;
  temasCache = est.temas;
  const sel = $('#f-tema');
  const actual = sel.value;
  sel.innerHTML = '<option value="">Todos</option>' + est.temas.map((t) => `<option>${esc(t.tema)}</option>`).join('');
  sel.value = actual;
  for (const id of ['#f-carpeta', '#b-carpeta']) {
    const c = $(id), prev = c.value;
    c.innerHTML = (id === '#f-carpeta' ? '<option value="">Todas</option>' : '<option value="">Todas</option>') + est.por_carpeta.filter((x) => x.carpeta !== '(sin carpeta)').map((x) => `<option>${esc(x.carpeta)}</option>`).join('');
    c.value = prev;
  }
  $('#lista-carpetas').innerHTML = est.por_carpeta.filter((x) => x.carpeta !== '(sin carpeta)').map((x) => `<option value="${esc(x.carpeta)}">`).join('');
  const barras = (items, clave, onclick) => {
    const max = Math.max(1, ...items.map((i) => i.n));
    return `<ul class="barras">${items.map((i) => `<li><button data-k="${esc(onclick || '')}" data-v="${esc(i[clave])}">${esc(i[clave])}</button><span class="pista"><span class="rell" style="display:block;width:${(i.n / max) * 100}%"></span></span><span>${i.n}</span></li>`).join('')}</ul>`;
  };
  const porEst = Object.fromEntries(est.por_estado.map((e) => [e.estado, e.n]));
  $('#panorama').innerHTML = est.total
    ? `<div class="resumen-linea">
        <div><b>${est.total}</b><span>documentos</span></div>
        <div><b>${est.con_pdf}</b><span>con PDF indexado</span></div>
        <div><b>${est.con_ficha}</b><span>con ficha de lectura</span></div>
        <div><b>${porEst.por_leer || 0}</b><span>por leer</span></div>
        <div><b>${est.articulos_sin_doi}</b><span>artículos sin DOI</span></div>
      </div>
      <div class="panorama">
        <div><h2>Por año</h2>${barras(est.por_anio.map((a) => ({ n: a.n, anio: a.anio })), 'anio')}</div>
        <div><h2>Por fuente</h2>${barras(est.por_fuente, 'fuente', 'fuente')}</div>
        <div><h2>Por tema</h2>${barras(est.temas.slice(0, 10), 'tema', 'tema')}</div>
      </div>`
    : `<p class="vacio">La biblioteca está vacía. Sube tus PDF desde «Biblioteca» con el botón «Subir PDF».</p>`;
  $$('#panorama .barras button[data-k="tema"]').forEach((b) => b.addEventListener('click', () => { $('#f-tema').value = b.dataset.v; $('#q').value ||= b.dataset.v; $('#f-buscar').requestSubmit(); }));
}
$('#f-buscar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const p = new URLSearchParams({ q: $('#q').value });
  if ($('#f-tema').value) p.set('tema', $('#f-tema').value);
  if ($('#f-carpeta').value) p.set('carpeta', $('#f-carpeta').value);
  if ($('#f-autor').value) p.set('autor', $('#f-autor').value);
  if ($('#f-desde').value) p.set('anio_desde', $('#f-desde').value);
  if ($('#f-hasta').value) p.set('anio_hasta', $('#f-hasta').value);
  const cont = $('#resultados');
  try {
    const r = await api('/api/search?' + p);
    cont.innerHTML = r.total
      ? `<p class="nota">${r.total} documento(s) para «${esc(r.consulta)}», del más al menos relevante.</p>` +
        r.resultados.map((d) => `<article class="resultado" data-id="${d.id}" tabindex="0" role="button">
          <div class="titulo">${esc(d.titulo)}</div>
          <div class="meta">${esc(d.autores.join('; ') || 'Sin autor')} · ${d.anio ?? 's. f.'} · ${esc(d.fuente || d.tipo)}</div>
          ${d.fragmentos.map((f) => `<p class="fragmento"><small>p. ${f.pagina}</small>${marcar(f.texto)}</p>`).join('')}
        </article>`).join('')
      : `<p class="vacio">No hay documentos que coincidan con «${esc(r.consulta)}». Prueba con menos palabras o quita los filtros.</p>`;
    $$('.resultado', cont).forEach(abrirAlClick);
  } catch (e) { cont.innerHTML = `<p class="msg-err">${esc(e.message)}</p>`; }
});
function abrirAlClick(el) {
  const f = () => abrirDetalle(Number(el.dataset.id));
  el.addEventListener('click', f);
  el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), f()));
}

// ---------------------------------------------------------------- biblioteca
async function cargarBiblioteca() {
  cargarPanorama(); // mantiene al día los filtros de carpeta y tema
  const p = new URLSearchParams({ organizar_por: $('#b-orden').value });
  if ($('#b-estado').value) p.set('estado', $('#b-estado').value);
  if ($('#b-carpeta').value) p.set('carpeta', $('#b-carpeta').value);
  const r = await api('/api/docs?' + p).catch((e) => ({ error: e.message }));
  const cont = $('#lista');
  if (r.error) return (cont.innerHTML = `<p class="msg-err">${esc(r.error)}</p>`);
  if (!r.total_documentos) return (cont.innerHTML = '<p class="vacio">Aún no hay documentos. Sube un PDF o crea una referencia manual.</p>');
  cont.innerHTML = r.grupos.map((g) => `<div class="grupo"><h2>${esc(g.clave)}</h2><span>${g.cantidad} documento(s)</span></div>` + g.documentos.map((d) => `
    <article class="doc" data-id="${d.id}" tabindex="0" role="button">
      <div><div class="titulo">${esc(d.titulo)}</div>
        <div class="meta">${esc(d.autores.join('; ') || 'Sin autor')} · ${d.anio ?? 's. f.'} · ${esc(d.fuente || d.tipo)}</div>
        <div class="chips">${d.temas.map((t) => `<span class="chip tema">${esc(t)}</span>`).join('')}</div></div>
      <div class="chips" style="align-content:start;justify-content:flex-end">
        <span class="chip neutro">${ESTADOS[d.estado]}</span>${d.carpeta ? `<span class="chip carpeta">${esc(d.carpeta)}</span>` : ''}${d.tiene_pdf ? '<span class="chip ok">PDF</span>' : ''}</div>
    </article>`).join('')).join('');
  $$('.doc', cont).forEach(abrirAlClick);
}
$('#b-orden').addEventListener('change', cargarBiblioteca);
$('#b-estado').addEventListener('change', cargarBiblioteca);
$('#b-carpeta').addEventListener('change', cargarBiblioteca);
$('#b-subir').addEventListener('click', () => $('#b-file').click());
$('#b-file').addEventListener('change', (e) => subirPdfs([...e.target.files]).then(() => (e.target.value = '')));
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach((t) => dz.addEventListener(t, (e) => (e.preventDefault(), dz.classList.add('sobre'))));
['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, (e) => (e.preventDefault(), dz.classList.remove('sobre'))));
dz.addEventListener('drop', (e) => subirPdfs([...e.dataTransfer.files]));
async function subirPdfs(files) {
  files = files.filter((f) => /\.pdf$/i.test(f.name));
  if (!files.length) return aviso('Solo se aceptan archivos .pdf', true);
  const fd = new FormData();
  files.forEach((f) => fd.append('pdf', f));
  $('#subida-msg').innerHTML = `<div class="msg">Indexando ${files.length} archivo(s)… leer el texto de cada PDF puede tardar unos segundos.</div>`;
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    $('#subida-msg').innerHTML = r.resultados.map((x) => x.ok
      ? `<div class="msg">Indexado «${esc(x.documento.titulo)}» (${x.n_paginas} págs.). ${esc(x.nota)} <a href="#" data-id="${x.documento.id}" class="rev">Revisar metadatos</a></div>`
      : /Ya existe un documento/.test(x.error)
        ? `<div class="msg info"><b>${esc(x.archivo)}</b> ya estaba en tu biblioteca${(x.error.match(/\((?:id|documento) (\d+)\)/) || [])[1] ? ' (documento ' + x.error.match(/\((?:id|documento) (\d+)\)/)[1] + ')' : ''}. No se duplicó.</div>`
        : `<div class="msg mal"><b>${esc(x.archivo)}</b>: ${esc(x.error)}</div>`).join('');
    $$('#subida-msg .rev').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); abrirDetalle(Number(a.dataset.id)); }));
    cargarBiblioteca();
  } catch (e) { $('#subida-msg').innerHTML = `<div class="msg mal">${esc(e.message)}</div>`; }
}

// campos del formulario de referencia (usado en nueva y en detalle)
function formReferencia(d = {}) {
  const v = (k) => esc(d[k] ?? '');
  const tipos = ['articulo', 'libro', 'capitulo', 'tesis', 'informe', 'web', 'otro'];
  return `
    <label class="ancho">Título<input name="titulo" required minlength="3" maxlength="500" value="${v('titulo')}"></label>
    <label class="ancho">Autores (Apellido, Nombre; Apellido, Nombre)<input name="autores" value="${esc(fmtAutores(d.autores))}"></label>
    <label>Año<input name="anio" type="number" min="1400" max="2100" value="${v('anio')}"></label>
    <label>Tipo<select name="tipo">${tipos.map((t) => `<option value="${t}" ${d.tipo === t ? 'selected' : ''}>${{ articulo: 'Artículo', libro: 'Libro', capitulo: 'Capítulo de libro', tesis: 'Tesis', informe: 'Informe', web: 'Página web', otro: 'Otro' }[t]}</option>`).join('')}</select></label>
    <label>Revista, editorial o institución<input name="fuente" maxlength="300" value="${v('fuente')}"></label>
    <label>Volumen<input name="volumen" maxlength="20" value="${v('volumen')}"></label>
    <label>Número<input name="numero" maxlength="20" value="${v('numero')}"></label>
    <label>Páginas (45-67)<input name="paginas" maxlength="30" value="${v('paginas')}"></label>
    <label>Edición (libros)<input name="edicion" maxlength="30" value="${v('edicion')}"></label>
    <label>DOI<input name="doi" placeholder="10.1000/xyz123" value="${v('doi')}"></label>
    <label>URL<input name="url" type="url" value="${v('url')}"></label>
    <label>Estado<select name="estado">${Object.entries(ESTADOS).map(([k, t]) => `<option value="${k}" ${d.estado === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Carpeta o capítulo<input name="carpeta" maxlength="60" list="lista-carpetas" value="${v('carpeta')}"></label>
    <label class="ancho">Temas (separados por coma)<input name="temas" value="${esc((d.temas || []).join(', '))}"></label>
    <label class="ancho">Resumen<textarea name="resumen" rows="4" maxlength="5000">${v('resumen')}</textarea></label>
    <label class="ancho">Notas<textarea name="notas" rows="2" maxlength="3000">${v('notas')}</textarea></label>`;
}
function leerFormReferencia(form, soloCambios = false) {
  const fd = new FormData(form);
  const o = {};
  for (const [k, val] of fd.entries()) {
    const s = String(val).trim();
    if (k === 'autores') o.autores = parseAutores(s);
    else if (k === 'temas') o.temas = s.split(',').map((x) => x.trim()).filter(Boolean);
    else if (k === 'anio') { if (s) o.anio = Number(s); }
    else if (k === 'carpeta') { if (s || soloCambios) o.carpeta = s; }
    else if (s || soloCambios) { if (s) o[k] = s; }
  }
  return o;
}
$('#b-nueva').addEventListener('click', () => {
  $('#f-nueva').innerHTML = formReferencia() + '<div class="ancho fila"><button class="primario">Guardar referencia</button></div>';
  $('#nueva').showModal();
});
$('#f-nueva').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/docs', { method: 'POST', body: leerFormReferencia(e.target) });
    $('#nueva').close();
    aviso(`Referencia guardada (id ${r.documento.id})`);
    cargarBiblioteca(); cargarPanorama();
  } catch (err) { aviso(err.message, true); }
});

// ---------------------------------------------------------------- detalle del documento
async function abrirDetalle(id, pestana = 'datos') {
  let r;
  try { r = await api('/api/docs/' + id); } catch (e) { return aviso(e.message, true); }
  const d = r.documento;
  const cuerpo = $('#d-cuerpo');
  cuerpo.innerHTML = `<div class="d-cab">
    <h2 id="d-titulo">${esc(d.titulo)}</h2>
    <p class="meta">${esc(fmtAutores(d.autores) || 'Sin autor')} · ${d.anio ?? 's. f.'} · id ${d.id}${d.archivo ? ' · PDF indexado, ' + d.n_paginas + ' págs.' : ''}</p>
    ${d.archivo ? '<p class="nota">Los metadatos de un PDF se extraen automáticamente y pueden ser inexactos: revísalos antes de citar.</p>' : ''}
    <div class="pestanas" role="tablist">
      ${['datos', 'texto', 'ficha', 'citas'].map((p) => `<button role="tab" data-p="${p}" class="${p === pestana ? 'sel' : ''}">${{ datos: 'Datos', texto: 'Texto del PDF', ficha: 'Ficha de lectura', citas: 'Citas' }[p]}</button>`).join('')}
    </div></div>
    <div id="d-panel"></div>`;
  $$('.pestanas button', cuerpo).forEach((b) => b.addEventListener('click', () => { $$('.pestanas button', cuerpo).forEach((x) => x.classList.toggle('sel', x === b)); pintarPestana(b.dataset.p, r); }));
  pintarPestana(pestana, r);
  if (!$('#detalle').open) $('#detalle').showModal();
}
function pintarPestana(p, r) {
  const d = r.documento, el = $('#d-panel');
  if (p === 'datos') {
    el.innerHTML = `<form class="form" id="f-edit">${formReferencia(d)}
      <div class="ancho fila acciones-form"><button class="primario">Guardar cambios</button>
      ${d.doi ? '<button type="button" id="d-doi">Completar desde el DOI</button>' : ''}
      ${d.archivo ? `<a class="boton" href="/api/docs/${d.id}/pdf" target="_blank" rel="noopener">Abrir PDF</a>` : ''}
      <button type="button" class="peligro" id="d-borrar">Eliminar referencia</button></div></form>`;
    $('#f-edit').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cambios = leerFormReferencia(e.target);
      for (const k of ['fuente', 'volumen', 'numero', 'paginas', 'edicion', 'doi', 'url', 'resumen', 'notas', 'carpeta']) cambios[k] ??= '';
      try { await api('/api/docs/' + d.id, { method: 'PATCH', body: cambios }); aviso('Cambios guardados'); abrirDetalle(d.id, 'datos'); cargarBiblioteca(); }
      catch (err) { aviso(err.message, true); }
    });
    $('#d-doi')?.addEventListener('click', async () => {
      try { const x = await api(`/api/docs/${d.id}/doi`, { method: 'POST', body: {} }); aviso(`Metadatos completados desde ${x.metadatos_desde}`); abrirDetalle(d.id, 'datos'); cargarBiblioteca(); }
      catch (err) { aviso(err.message, true); }
    });
    $('#d-borrar').addEventListener('click', async () => {
      if (!confirm(`¿Eliminar «${d.titulo}» y su ficha de lectura? El PDF no se borra del disco.`)) return;
      try { await api('/api/docs/' + d.id, { method: 'DELETE' }); $('#detalle').close(); aviso('Referencia eliminada'); cargarBiblioteca(); cargarPanorama(); }
      catch (err) { aviso(err.message, true); }
    });
  } else if (p === 'texto') {
    if (!d.archivo) return (el.innerHTML = '<p class="vacio">Esta referencia no tiene PDF. Súbelo desde «Biblioteca» para poder buscar dentro de su texto.</p>');
    el.innerHTML = `<div class="fila"><label>Página <input id="t-pag" type="number" min="1" max="${d.n_paginas}" value="1" style="width:6rem"></label><button id="t-ir">Leer</button></div><div id="t-out" class="pagina-texto"></div>`;
    const leer = async () => {
      try { const x = await api(`/api/docs/${d.id}/pagina/${$('#t-pag').value}`); $('#t-out').textContent = x.pagina.texto; } catch (e) { $('#t-out').textContent = e.message; }
    };
    $('#t-ir').addEventListener('click', leer); leer();
  } else if (p === 'ficha') {
    const f = r.ficha_md;
    const vacia = /aún no tiene ficha/.test(f);
    el.innerHTML = `${vacia ? '<p class="nota">Aún no hay ficha. Escríbela aquí o pídele al asistente que la prepare leyendo el PDF.</p>' : `<div class="ficha">${mdSimple(f)}</div><h3 style="margin-top:1rem">Editar ficha</h3>`}
      <form class="form" id="f-ficha">
        <label class="ancho">Resumen<textarea name="resumen" rows="3" required minlength="10"></textarea></label>
        <label class="ancho">Problema o pregunta<textarea name="problema" rows="2"></textarea></label>
        <label class="ancho">Método<textarea name="metodo" rows="2"></textarea></label>
        <label class="ancho">Hallazgos<textarea name="hallazgos" rows="2"></textarea></label>
        <label class="ancho">Limitaciones<textarea name="limitaciones" rows="2"></textarea></label>
        <label class="ancho">Relevancia para mi tesis<textarea name="relevancia" rows="2"></textarea></label>
        <div class="ancho fila"><button class="primario">Guardar ficha</button></div></form>`;
    if (d.archivo) {
      const b = document.createElement('div');
      b.className = 'fila';
      b.innerHTML = `<button type="button" id="f-auto">${vacia ? 'Crear borrador automático' : 'Reemplazar por borrador automático'}</button>`;
      el.prepend(b);
      $('#f-auto').addEventListener('click', async () => {
        try { await api(`/api/docs/${d.id}/ficha-auto`, { method: 'POST', body: { sobrescribir: !vacia } }); aviso('Borrador creado: revísalo y complétalo'); abrirDetalle(d.id, 'ficha'); }
        catch (err) { aviso(err.message, true); }
      });
    }
    $('#f-ficha').addEventListener('submit', async (e) => {
      e.preventDefault();
      const o = Object.fromEntries([...new FormData(e.target)].filter(([, v]) => String(v).trim()).map(([k, v]) => [k, String(v).trim()]));
      try { await api(`/api/docs/${d.id}/ficha`, { method: 'PUT', body: o }); aviso('Ficha guardada'); abrirDetalle(d.id, 'ficha'); }
      catch (err) { aviso(err.message, true); }
    });
  } else if (p === 'citas') {
    el.innerHTML = '<p class="nota">Cargando…</p>';
    Promise.all(['apa', 'mla'].map((estilo) => api('/api/cite', { method: 'POST', body: { id: d.id, estilo } }))).then(([a, m]) => {
      el.innerHTML = [a, m].map((c) => `<h3>${c.estilo}</h3><div class="biblio"><div class="ref">${c.referencia_html}
        <span class="en-texto">En el texto: ${esc(c.en_texto.parentetica)} · narrativa: ${esc(c.en_texto.narrativa)}</span>
        ${c.advertencias.map((w) => `<span class="aviso">Atención: ${esc(w)}</span>`).join('')}</div></div>
        <button data-copiar="${esc(c.referencia)}">Copiar referencia ${c.estilo}</button>`).join('');
      $$('[data-copiar]', el).forEach((b) => b.addEventListener('click', () => copiar(b.dataset.copiar)));
    });
  }
}
function mdSimple(md) {
  return esc(md).split('\n').map((l) => l.startsWith('### ') ? `<h3>${l.slice(4)}</h3>` : l.startsWith('## ') ? `<h3>${l.slice(3)}</h3>` : l.startsWith('- ') ? `<div>• ${l.slice(2)}</div>` : l.trim() ? `<div>${l}</div>` : '').join('');
}
async function copiar(txt) { try { await navigator.clipboard.writeText(txt); aviso('Copiado'); } catch { aviso('No se pudo copiar; selecciona el texto a mano', true); } }

// ---------------------------------------------------------------- citas y bibliografía
let textoBiblio = '';
async function cargarSeleccionCitas() {
  const r = await api('/api/docs?organizar_por=autor').catch(() => null);
  if (!r) return;
  const vistos = new Set();
  const docs = r.grupos.flatMap((g) => g.documentos).filter((d) => !vistos.has(d.id) && vistos.add(d.id));
  $('#c-docs').innerHTML = docs.length ? docs.map((d) => `<label><input type="checkbox" value="${d.id}"><span>${esc(d.titulo)}<br><span class="meta">${esc(d.autores.join('; ') || 'Sin autor')} · ${d.anio ?? 's. f.'}</span></span></label>`).join('') : '<p class="vacio">No hay documentos.</p>';
}
$('#c-todos').addEventListener('click', () => { const cs = $$('#c-docs input'); const t = cs.some((c) => !c.checked); cs.forEach((c) => (c.checked = t)); });
$('#c-gen').addEventListener('click', async () => {
  const ids = $$('#c-docs input:checked').map((c) => Number(c.value));
  if (!ids.length) return aviso('Marca al menos un documento', true);
  try {
    const r = await api('/api/bibliography', { method: 'POST', body: { ids, estilo: $('#c-estilo').value, idioma: $('#c-idioma').value } });
    textoBiblio = r.texto_plano;
    $('#c-salida').innerHTML = `<h2>${r.estilo} · ${r.total} referencia(s)</h2>` + r.referencias.map((x) => `<div class="ref">${esc(x.referencia_markdown).replace(/\*(.+?)\*/g, '<i>$1</i>')}${x.advertencias.map((w) => `<span class="aviso">Atención: ${esc(w)}</span>`).join('')}</div>`).join('');
    $('#c-copiar').disabled = false;
  } catch (e) { aviso(e.message, true); }
});
$('#c-copiar').addEventListener('click', () => copiar(textoBiblio));

// ---------------------------------------------------------------- asistente
const SUG = ['¿Qué documentos hablan de seguridad en agentes de IA?', 'Dame la cita APA del documento sobre gestión de referencias', 'Organiza mi biblioteca por tema', 'Hazme la ficha de lectura del documento sobre recuperación aumentada', 'Genera la bibliografía en MLA de todo lo que tengo sobre agentes'];
$('#a-sug').innerHTML = SUG.map((s) => `<button type="button">${esc(s)}</button>`).join('');
$$('#a-sug button').forEach((b) => b.addEventListener('click', () => { $('#a-msg').value = b.textContent; $('#f-chat').requestSubmit(); }));
const sesionId = 's' + Math.random().toString(36).slice(2, 10);
$('#a-key').value = sessionStorage.getItem('gt-key') || '';
$('#a-key').addEventListener('input', (e) => sessionStorage.setItem('gt-key', e.target.value));
$('#a-prov').addEventListener('change', actualizarAvisoModelo);
function actualizarAvisoModelo() {
  const p = $('#a-prov').value;
  const el = $('#a-aviso');
  if (p === 'simulado') el.textContent = 'Modo simulado: un planificador por reglas, sin IA. Sirve para probar el flujo completo sin gastar API o si falla la red; no entiende lenguaje libre.';
  else {
    const hay = salud?.proveedores?.[p];
    el.textContent = `${p === 'claude' ? 'Claude' : 'Gemini'}: ${hay ? 'hay una API key en el servidor (.env).' : 'escribe tu API key arriba (se guarda solo en esta pestaña) o ponla en el archivo .env.'} Modelo por defecto: ${salud?.modelos?.[p] ?? '…'}; puedes escribir otro en el campo.`;
  }
  $('#a-key').hidden = p === 'simulado'; $('#a-modelo').hidden = p === 'simulado';
}
$('#a-reset').addEventListener('click', async () => { await api('/api/chat/reset', { method: 'POST', body: { sesion: sesionId } }); $('#chat').innerHTML = ''; });
function mdChat(t) {
  const lineas = esc(t).split('\n');
  let html = '', lista = false;
  for (const l of lineas) {
    const item = l.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
    if (item) { if (!lista) { html += '<ul>'; lista = true; } html += `<li>${inline(item[1])}</li>`; }
    else { if (lista) { html += '</ul>'; lista = false; } if (l.trim()) html += `<p>${inline(l)}</p>`; }
  }
  return html + (lista ? '</ul>' : '');
}
const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(?<![*\w])\*(?!\s)(.+?)\*(?!\w)/g, '<i>$1</i>').replace(/_\((.+?)\)_/g, '<span class="atenuado">($1)</span>');
$('#f-chat').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#a-msg').value.trim();
  if (!msg) return;
  $('#a-msg').value = '';
  const chat = $('#chat');
  chat.insertAdjacentHTML('beforeend', `<div class="msg-u">${esc(msg)}</div>`);
  $('#a-enviar').disabled = true;
  const tools = new Map();
  let burbuja = null;
  const bajar = () => window.scrollTo({ top: document.body.scrollHeight });
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sesion: sesionId, mensaje: msg, proveedor: $('#a-prov').value, apiKey: $('#a-key').value, modelo: $('#a-modelo').value }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
    const lector = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
    while (true) {
      const { value, done } = await lector.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const linea = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!linea.trim()) continue;
        const ev = JSON.parse(linea);
        if (ev.type === 'texto') { burbuja = document.createElement('div'); burbuja.className = 'msg-a'; burbuja.innerHTML = mdChat(ev.texto); chat.append(burbuja); }
        else if (ev.type === 'tool_call') {
          const d = document.createElement('details'); d.className = 'tool';
          d.innerHTML = `<summary>${esc(ev.name)}(${esc(JSON.stringify(ev.args)).slice(0, 110)}) · ejecutando…</summary><pre>${esc(JSON.stringify(ev.args, null, 2))}</pre>`;
          chat.append(d); tools.set(ev.id, d);
        } else if (ev.type === 'tool_result') {
          const d = tools.get(ev.id);
          if (d) { d.classList.toggle('mal', !ev.ok); d.querySelector('summary').textContent = d.querySelector('summary').textContent.replace('ejecutando…', ev.ok ? 'ok' : 'error'); d.querySelector('pre').textContent += '\n\n→ ' + ev.resumen; }
        } else if (ev.type === 'confirmacion') {
          const c = document.createElement('div'); c.className = 'confirmar';
          c.innerHTML = `<p><b>El asistente quiere eliminar</b> «${esc(ev.titulo || 'documento ' + ev.args.id)}». No se ha borrado nada: esta acción necesita tu confirmación.</p><div class="fila"><button class="peligro" data-a="1">Sí, eliminar</button><button data-a="0">Cancelar</button></div>`;
          c.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
            c.querySelectorAll('button').forEach((x) => (x.disabled = true));
            try { const x = await api('/api/chat/confirmar', { method: 'POST', body: { pid: ev.pid, aceptar: b.dataset.a === '1' } }); c.querySelector('p').textContent = x.ejecutado ? 'Documento eliminado.' : 'Eliminación cancelada.'; if (x.ejecutado) { cargarBiblioteca(); cargarPanorama(); } }
            catch (err) { c.querySelector('p').textContent = err.message; }
          }));
          chat.append(c);
        } else if (ev.type === 'error') chat.insertAdjacentHTML('beforeend', `<div class="msg-err">${esc(ev.error)}</div>`);
        bajar();
      }
    }
  } catch (err) { chat.insertAdjacentHTML('beforeend', `<div class="msg-err">${esc(err.message)}</div>`); }
  finally { $('#a-enviar').disabled = false; bajar(); cargarBiblioteca(); }
});

// ---------------------------------------------------------------- laboratorio MCP
let cat = null, seleccion = null;
function ejemplo(schema) {
  const o = {};
  for (const [k, p] of Object.entries(schema?.properties || {})) {
    if (!(schema.required || []).includes(k)) continue;
    o[k] = p.type === 'number' || p.type === 'integer' ? 1 : p.type === 'array' ? [] : p.type === 'boolean' || p.const === true ? true : p.enum ? p.enum[0] : p.type === 'object' ? {} : 'texto';
  }
  const props = schema?.properties || {};
  if (!Object.keys(o).length) {
    if ('consulta' in props) o.consulta = 'machine learning';
    else if ('texto' in props) o.texto = 'machine learning';
  }
  return o;
}
async function cargarLab() {
  cat = await api('/api/mcp/catalogo').catch(() => null);
  if (!cat) return;
  const li = (items, tipo, nombre, extra = () => '') => items.map((x, i) => `<li><button data-t="${tipo}" data-i="${i}">${esc(nombre(x))}${extra(x)}</button></li>`).join('');
  $('#l-tools').innerHTML = li(cat.tools, 'tool', (t) => t.name, (t) => (t.annotations?.destructiveHint ? '<span class="tag">destructiva</span>' : ''));
  $('#l-res').innerHTML = li(cat.resources, 'res', (r) => r.uri) + li(cat.resourceTemplates, 'tpl', (r) => r.uriTemplate);
  $('#l-prompts').innerHTML = cat.prompts.map((p) => `<li><button data-t="prompt" data-i="0">${esc(p.name)}</button></li>`).join('');
  $$('.catalogo button').forEach((b) => b.addEventListener('click', () => elegir(b)));
}
function elegir(b) {
  $$('.catalogo button').forEach((x) => x.classList.toggle('sel', x === b));
  const i = Number(b.dataset.i), t = b.dataset.t;
  seleccion = { t, i };
  const run = $('#l-run'); run.disabled = false;
  if (t === 'tool') {
    const x = cat.tools[i];
    $('#l-titulo').textContent = x.name; $('#l-desc').textContent = x.description;
    $('#l-args').value = JSON.stringify(ejemplo(x.inputSchema), null, 2); $('#l-args').disabled = false;
    $('#l-out').textContent = 'Esquema de entrada:\n' + JSON.stringify(x.inputSchema.properties, null, 2); run.textContent = 'Ejecutar tool';
  } else if (t === 'res' || t === 'tpl') {
    const x = t === 'res' ? cat.resources[i] : cat.resourceTemplates[i];
    $('#l-titulo').textContent = x.name; $('#l-desc').textContent = x.description || '';
    $('#l-args').value = t === 'res' ? x.uri : x.uriTemplate.replace('{id}', '1'); $('#l-args').disabled = false;
    $('#l-out').textContent = ''; run.textContent = 'Leer resource';
  } else {
    const x = cat.prompts[0];
    $('#l-titulo').textContent = 'prompt: ' + x.name; $('#l-desc').textContent = x.description; $('#l-args').value = ''; $('#l-args').disabled = true;
    $('#l-out').textContent = 'Los prompts son plantillas que el servidor ofrece al cliente; este lo usa el asistente para preparar fichas.'; run.disabled = true;
  }
}
$('#l-run').addEventListener('click', async () => {
  const out = $('#l-out');
  try {
    if (seleccion.t === 'tool') {
      const args = JSON.parse($('#l-args').value || '{}');
      const r = await api('/api/mcp/call', { method: 'POST', body: { name: cat.tools[seleccion.i].name, args } });
      out.textContent = (r.isError ? 'ERROR de la tool:\n' : '') + (typeof r.resultado === 'string' ? r.resultado : JSON.stringify(r.resultado, null, 2));
    } else {
      const r = await api('/api/mcp/resource?uri=' + encodeURIComponent($('#l-args').value.trim()));
      out.textContent = r.texto;
    }
  } catch (e) { out.textContent = 'Error: ' + e.message; }
});

// ---------------------------------------------------------------- arranque
await cargarSalud();
conectarEventos();
ir(vistas.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'inicio');
actualizarAvisoModelo();
