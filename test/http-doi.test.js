// Pruebas del transporte HTTP, del registro por DOI (contra un Crossref SIMULADO), carpetas y fichas automáticas.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { FIXTURES } from './helpers.js';

const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

// Servidor Crossref falso: solo conoce un DOI.
function crossrefFalso() {
  const srv = http.createServer((req, res) => {
    if (req.url === '/works/10.9999/prueba.001') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ message: {
        title: ['Título oficial desde Crossref'], author: [{ family: 'Pérez', given: 'Ana María' }, { family: 'Díaz', given: 'Luis' }],
        issued: { 'date-parts': [[2021]] }, 'container-title': ['Revista Simulada'], volume: '7', issue: '2', page: '10-20', type: 'journal-article',
        abstract: '<jats:p>Resumen <b>simulado</b>.</jats:p>', URL: 'https://doi.org/10.9999/prueba.001',
      } }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

async function prepararHttp(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-http-'));
  const cr = await crossrefFalso();
  process.env.GESTOR_DOI_CROSSREF_BASE = `http://127.0.0.1:${cr.address().port}`;
  process.env.GESTOR_DOI_OPENALEX_BASE = `http://127.0.0.1:${cr.address().port}/openalex`;
  const { iniciarMcpHttp } = await import('../src/mcp/http.js');
  const s = await iniciarMcpHttp({ dataDir, port: 0 });
  t.after(async () => { await s.cerrar(); cr.close(); delete process.env.GESTOR_DOI_CROSSREF_BASE; delete process.env.GESTOR_DOI_OPENALEX_BASE; fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  let n = 0;
  const rpc = async (method, params, token = s.token) => {
    const r = await fetch(s.url, { method: 'POST', headers: { ...H, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const llamar = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const texto = r.body?.result?.content?.[0]?.text ?? '';
    let json = null; try { json = JSON.parse(texto); } catch {}
    return { status: r.status, isError: Boolean(r.body?.result?.isError), texto, json };
  };
  const copiar = (n2) => { fs.mkdirSync(path.join(dataDir, 'biblioteca'), { recursive: true }); fs.copyFileSync(path.join(FIXTURES, n2), path.join(dataDir, 'biblioteca', n2)); };
  return { s, dataDir, rpc, llamar, copiar };
}

test('HTTP: sin token o con token falso responde 401', async (t) => {
  const { s, rpc } = await prepararHttp(t);
  assert.equal((await rpc('tools/list', {}, null)).status, 401);
  assert.equal((await rpc('tools/list', {}, 'x'.repeat(48))).status, 401);
  assert.equal((await rpc('tools/list', {})).status, 200);
  const r = await fetch(s.url, { method: 'GET', headers: { Authorization: `Bearer ${s.token}` } });
  assert.equal(r.status, 405);
});

test('HTTP: rechaza un encabezado Host ajeno (anti DNS-rebinding)', async (t) => {
  const { s } = await prepararHttp(t);
  const u = new URL(s.url);
  const status = await new Promise((resolve) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { ...H, Host: 'evil.example', Authorization: `Bearer ${s.token}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  });
  assert.ok(status >= 400, `esperaba rechazo, obtuvo ${status}`);
});

test('HTTP: lista herramientas con los nombres de la ficha del caso', async (t) => {
  const { rpc } = await prepararHttp(t);
  const nombres = (await rpc('tools/list', {})).body.result.tools.map((x) => x.name);
  for (const n of ['buscar_documentos', 'registrar_documento', 'crear_ficha', 'generar_referencia', 'exportar_bibliografia', 'organizar']) assert.ok(nombres.includes(n), `falta ${n}`);
  assert.ok(nombres.length >= 5);
});

test('DOI: registrar_documento completa los metadatos desde Crossref (simulado)', async (t) => {
  const { llamar, copiar } = await prepararHttp(t);
  copiar('demo_gestion_referencias.pdf');
  const r = await llamar('registrar_documento', { ruta_pdf: 'demo_gestion_referencias.pdf', doi: '10.9999/prueba.001', carpeta: 'Capítulo 2' });
  assert.equal(r.isError, false, r.texto);
  assert.equal(r.json.metadatos_desde, 'crossref');
  const d = r.json.documento;
  assert.equal(d.titulo, 'Título oficial desde Crossref');
  assert.equal(d.anio, 2021);
  assert.equal(d.fuente, 'Revista Simulada');
  assert.deepEqual(d.autores, ['Pérez, Ana María', 'Díaz, Luis']);
  assert.equal(d.carpeta, 'Capítulo 2');
  // y la referencia APA sale con esos datos
  const ref = await llamar('generar_referencia', { id_documento: d.id, formato: 'apa' });
  assert.match(ref.json.referencia, /Pérez, A\. M\., y Díaz, L\. \(2021\)/);
  assert.match(ref.json.referencia, /https:\/\/doi\.org\/10\.9999\/prueba\.001/);
});

test('DOI: un DOI inexistente no impide registrar y avisa; un DOI mal escrito se rechaza', async (t) => {
  const { llamar, copiar } = await prepararHttp(t);
  copiar('demo_gestion_referencias.pdf');
  const r = await llamar('registrar_documento', { ruta_pdf: 'demo_gestion_referencias.pdf', doi: '10.9999/no.existe' });
  assert.equal(r.isError, false, r.texto);
  assert.match(r.json.aviso_doi, /no existe en Crossref ni en OpenAlex/);
  assert.match(r.json.metadatos_desde, /pdf/);
  const mal = await llamar('registrar_documento', { ruta_pdf: 'demo_gestion_referencias.pdf', doi: 'esto-no-es-un-doi' });
  assert.equal(mal.isError, true);
});

test('DOI: completar_desde_doi corrige un documento ya registrado', async (t) => {
  const { llamar } = await prepararHttp(t);
  const c = await llamar('agregar_referencia', { titulo: 'Titulo mal escrito', doi: '10.9999/prueba.001' });
  const r = await llamar('completar_desde_doi', { id: c.json.documento.id });
  assert.equal(r.isError, false, r.texto);
  assert.equal(r.json.documento.titulo, 'Título oficial desde Crossref');
  assert.ok(r.json.campos_modificados.includes('titulo'));
});

test('Carpetas: organizar, filtrar y exportar la bibliografía de un capítulo', async (t) => {
  const { llamar, dataDir } = await prepararHttp(t);
  const a = await llamar('agregar_referencia', { titulo: 'Documento A', autores: [{ apellido: 'Zuluaga', nombre: 'Ana' }], anio: 2020, fuente: 'Rev', volumen: '1', doi: '10.1111/a' });
  const b = await llamar('agregar_referencia', { titulo: 'Documento B', autores: [{ apellido: 'Arias', nombre: 'Beto' }], anio: 2021, fuente: 'Rev', volumen: '1', doi: '10.1111/b' });
  await llamar('agregar_referencia', { titulo: 'Documento C', autores: [{ apellido: 'Cano', nombre: 'Cris' }], anio: 2022, fuente: 'Rev', volumen: '1', doi: '10.1111/c' });
  assert.equal((await llamar('organizar', { id_documento: a.json.documento.id, carpeta: 'Capítulo 3', etiquetas: ['mcp'] })).isError, false);
  await llamar('organizar', { id_documento: b.json.documento.id, carpeta: 'Capítulo 3' });
  assert.equal((await llamar('organizar', { id_documento: 999, carpeta: 'X' })).isError, true);
  assert.equal((await llamar('organizar', { id_documento: a.json.documento.id })).isError, true);
  const lista = await llamar('listar_documentos', { organizar_por: 'carpeta' });
  const claves = lista.json.grupos.map((g) => `${g.clave}:${g.cantidad}`);
  assert.deepEqual(claves.sort(), ['(sin carpeta):1', 'Capítulo 3:2']);
  const exp = await llamar('exportar_bibliografia', { proyecto: 'Capítulo 3', formato: 'apa', guardar_archivo: true });
  assert.equal(exp.json.total, 2);
  assert.ok(exp.json.texto_plano.indexOf('Arias') < exp.json.texto_plano.indexOf('Zuluaga'), 'orden alfabético');
  assert.ok(path.isAbsolute(exp.json.archivo));
  assert.ok(exp.json.archivo.startsWith(fs.realpathSync(dataDir)) || exp.json.archivo.startsWith(dataDir));
  assert.ok(fs.existsSync(exp.json.archivo));
  assert.equal((await llamar('exportar_bibliografia', { proyecto: 'No existe', formato: 'apa' })).isError, true);
});

test('Ficha automática: solo frases literales del PDF con su página', async (t) => {
  const { llamar, copiar, rpc } = await prepararHttp(t);
  copiar('demo_gestion_referencias.pdf');
  const reg = await llamar('registrar_documento', { ruta_pdf: 'demo_gestion_referencias.pdf' });
  assert.equal(reg.isError, false, reg.texto);
  const id = reg.json.documento.id;
  const f = await llamar('crear_ficha', { id_documento: id });
  assert.equal(f.isError, false, f.texto);
  assert.equal(f.json.borrador_automatico, true);
  assert.ok(f.json.secciones_encontradas.includes('metodo') && f.json.secciones_encontradas.includes('hallazgos'), JSON.stringify(f.json));
  // toda cita textual de la ficha debe existir literalmente en la página que indica
  const lect = await rpc('resources/read', { uri: `tesis://fichas/${id}` });
  const md = lect.body.result.contents[0].text;
  assert.match(md, /Borrador automático/);
  const citas = [...md.matchAll(/- «(.+?)» \(p\. (\d+)\)/g)];
  assert.ok(citas.length >= 1, 'debe haber citas textuales');
  for (const [, texto, pag] of citas) {
    const p = await llamar('obtener_documento', { id, pagina: Number(pag) });
    const norm = (x) => x.replace(/\s+/g, ' ');
    assert.ok(norm(p.json.pagina.texto).includes(norm(texto)), `la cita no está literal en p. ${pag}: ${texto}`);
  }
  // una ficha manual no se pisa sin sobrescribir
  await llamar('guardar_ficha_lectura', { id, resumen: 'Ficha escrita a mano para la prueba.' });
  const otra = await llamar('crear_ficha', { id_documento: id });
  assert.equal(otra.isError, true);
  assert.equal((await llamar('crear_ficha', { id_documento: id, sobrescribir: true })).isError, false);
});

test('Automatización: procesar_pdfs_nuevos registra, crea ficha y no repite avisos', async (t) => {
  const { llamar, copiar, dataDir } = await prepararHttp(t);
  const dir = path.join(dataDir, 'biblioteca');
  copiar('demo_gestion_referencias.pdf');
  copiar('demo_rag_educacion.pdf');
  fs.writeFileSync(path.join(dir, 'roto.pdf'), '%PDF-1.4\nesto no es un pdf real\n');
  const viejo = new Date(Date.now() - 60000);
  for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), viejo, viejo);
  // un archivo recién copiado no se toca todavía
  copiar('demo_mcp_arquitectura.pdf');
  fs.utimesSync(path.join(dir, 'demo_mcp_arquitectura.pdf'), new Date(), new Date());

  const r1 = await llamar('procesar_pdfs_nuevos', {});
  assert.equal(r1.isError, false, r1.texto);
  assert.equal(r1.json.hay_novedades, true);
  assert.equal(r1.json.nuevos, 2);
  assert.equal(r1.json.con_error, 1);
  assert.equal(r1.json.en_copia, 1);
  assert.match(r1.json.mensaje, /Se registraron 2 documento/);
  assert.ok(r1.json.procesados.every((p) => p.ficha_borrador));
  // las fichas quedaron guardadas
  const d = await llamar('obtener_documento', { id: r1.json.procesados[0].id });
  assert.equal(d.json.tiene_ficha, true);

  // segunda ejecución: lo ya registrado y lo que falló no vuelven a generar aviso
  const r2 = await llamar('procesar_pdfs_nuevos', {});
  assert.equal(r2.json.hay_novedades, false);
  assert.equal(r2.json.omitidos_por_error_previo, 1);
  assert.equal(r2.json.mensaje, 'Sin documentos nuevos en la carpeta.');

  // cuando el archivo en copia envejece, se procesa
  const viejo2 = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(dir, 'demo_mcp_arquitectura.pdf'), viejo2, viejo2);
  const r3 = await llamar('procesar_pdfs_nuevos', {});
  assert.equal(r3.json.nuevos, 1);
});

test('actualizar_referencia: una cadena vacía en doi/url los quita (lo que envía el formulario de la interfaz)', async (t) => {
  const { llamar } = await prepararHttp(t);
  const c = await llamar('agregar_referencia', { titulo: 'Con DOI para quitar', doi: '10.1234/quitar', url: 'https://ejemplo.com/x' });
  const r = await llamar('actualizar_referencia', { id: c.json.documento.id, doi: '', url: '', carpeta: 'Capítulo 1' });
  assert.equal(r.isError, false, r.texto);
  assert.equal(r.json.documento.doi, null);
  assert.equal(r.json.documento.carpeta, 'Capítulo 1');
  const mal = await llamar('actualizar_referencia', { id: c.json.documento.id, doi: 'no-es-doi' });
  assert.equal(mal.isError, true);
});
