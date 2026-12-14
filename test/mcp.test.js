import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { conectarServidor } from './helpers.js';

let s;
const PDFS = ['demo_mcp_arquitectura.pdf', 'demo_rag_educacion.pdf', 'demo_gestion_referencias.pdf'];
before(async () => {
  s = await conectarServidor();
  PDFS.forEach((p) => s.copiarPdf(p));
});
after(async () => s.cerrar());

test('el servidor anuncia ≥3 tools, resources y un prompt', async () => {
  const tools = (await s.client.listTools()).tools.map((t) => t.name);
  for (const n of ['buscar_documentos', 'listar_documentos', 'indexar_pdf', 'generar_cita', 'generar_bibliografia', 'guardar_ficha_lectura', 'eliminar_referencia'])
    assert.ok(tools.includes(n), `falta la tool ${n}`);
  assert.ok(tools.length >= 10);
  const res = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.ok(res.includes('biblioteca://catalogo'));
  const tpl = (await s.client.listResourceTemplates()).resourceTemplates.map((r) => r.uriTemplate);
  assert.ok(tpl.includes('biblioteca://documento/{id}'));
  assert.equal((await s.client.listPrompts()).prompts[0].name, 'preparar_ficha');
});

test('indexar_pdf extrae texto y metadatos sugeridos', async () => {
  const r = await s.llamar('indexar_pdf', { archivo: 'demo_rag_educacion.pdf' });
  assert.equal(r.isError, false, r.texto);
  assert.equal(r.json.indexado, true);
  assert.ok(r.json.n_paginas >= 2);
  assert.match(r.json.documento.titulo, /Recuperaci/);
  assert.equal(r.json.documento.anio, 2024);
  assert.ok(r.json.documento.autores[0].includes('Salazar') || r.json.documento.autores[0].includes('Ortega'));
});

test('no se puede indexar dos veces el mismo PDF', async () => {
  const r = await s.llamar('indexar_pdf', { archivo: 'demo_rag_educacion.pdf' });
  assert.equal(r.isError, true);
  assert.match(r.texto, /ya está indexado/);
});

test('SEGURIDAD: path traversal y archivos que no son PDF son rechazados', async () => {
  for (const archivo of ['../../etc/passwd', '../package.json', '/etc/passwd', 'noexiste.pdf']) {
    const r = await s.llamar('indexar_pdf', { archivo });
    assert.equal(r.isError, true, archivo);
  }
  fs.writeFileSync(path.join(s.dataDir, 'biblioteca', 'falso.pdf'), 'esto no es un pdf, solo texto');
  const r = await s.llamar('indexar_pdf', { archivo: 'falso.pdf' });
  assert.equal(r.isError, true);
  assert.match(r.texto, /no es un PDF válido/);
  fs.writeFileSync(path.join(s.dataDir, 'biblioteca', 'nota.txt'), 'hola');
  assert.equal((await s.llamar('indexar_pdf', { archivo: 'nota.txt' })).isError, true);
});

test('agregar_referencia valida entradas (año, DOI, URL, título)', async () => {
  const base = { titulo: 'Un libro de prueba', tipo: 'libro', autores: [{ apellido: 'Sommerville', nombre: 'Ian' }], anio: 2011, fuente: 'Pearson' };
  assert.equal((await s.llamar('agregar_referencia', { ...base, anio: 3000 })).isError, true);
  assert.equal((await s.llamar('agregar_referencia', { ...base, doi: 'no-es-un-doi' })).isError, true);
  assert.equal((await s.llamar('agregar_referencia', { ...base, url: 'javascript:alert(1)' })).isError, true);
  assert.equal((await s.llamar('agregar_referencia', { ...base, titulo: 'ab' })).isError, true);
  const ok = await s.llamar('agregar_referencia', { ...base, temas: ['ingeniería de software'] });
  assert.equal(ok.isError, false, ok.texto);
});

test('rechaza DOI duplicado', async () => {
  const a = { titulo: 'Artículo con DOI', tipo: 'articulo', doi: 'https://doi.org/10.1234/abc.1', anio: 2020 };
  assert.equal((await s.llamar('agregar_referencia', a)).isError, false);
  const dup = await s.llamar('agregar_referencia', { ...a, titulo: 'Otro título' });
  assert.equal(dup.isError, true);
  assert.match(dup.texto, /Ya existe/);
});

test('buscar_documentos encuentra por contenido del PDF y devuelve página', async () => {
  await s.llamar('indexar_pdf', { archivo: 'demo_mcp_arquitectura.pdf' });
  await s.llamar('indexar_pdf', { archivo: 'demo_gestion_referencias.pdf' });
  const r = await s.llamar('buscar_documentos', { consulta: 'recuperacion BM25 vectorial' }); // sin tildes a propósito
  assert.equal(r.isError, false);
  assert.ok(r.json.total >= 1);
  assert.match(r.json.resultados[0].titulo, /Recuperaci/);
  assert.ok(r.json.resultados[0].fragmentos[0].pagina >= 1);
});

test('buscar_documentos es seguro frente a sintaxis FTS y devuelve vacío sin romperse', async () => {
  for (const q of ['" OR 1=1 --', 'a* NEAR/3 b', '()))((', 'zzzzzz inexistente']) {
    const r = await s.llamar('buscar_documentos', { consulta: q + ' xx' });
    assert.equal(r.isError, false, q + ' => ' + r.texto);
  }
});

test('listar_documentos organiza por autor, anio, tema y fuente', async () => {
  for (const organizar_por of ['autor', 'anio', 'tema', 'titulo', 'fuente', 'tipo']) {
    const r = await s.llamar('listar_documentos', { organizar_por });
    assert.equal(r.isError, false);
    assert.ok(r.json.grupos.length >= 1, organizar_por);
  }
  const anios = (await s.llamar('listar_documentos', { organizar_por: 'anio' })).json.grupos.map((g) => g.clave);
  assert.deepEqual(anios, [...anios].sort((a, b) => b.localeCompare(a)), 'años de más reciente a más antiguo');
});

test('generar_cita APA y MLA para un artículo con todos los datos', async () => {
  const c = await s.llamar('agregar_referencia', {
    titulo: 'Atención es todo lo que necesitas', tipo: 'articulo', anio: 2021, fuente: 'Revista de Sistemas',
    volumen: '12', numero: '3', paginas: '45-67', doi: '10.1000/xyz123',
    autores: [{ apellido: 'Pérez', nombre: 'Juan Carlos' }, { apellido: 'Gómez', nombre: 'Ana' }],
  });
  const id = c.json.documento.id;
  const apa = (await s.llamar('generar_cita', { id, estilo: 'apa' })).json;
  assert.match(apa.referencia, /^Pérez, J\. C\., ?(&|y) Gómez, A\. \(2021\)\. Atención es todo lo que necesitas\. Revista de Sistemas, 12\(3\), 45–67\. https:\/\/doi\.org\/10\.1000\/xyz123$/);
  assert.equal(apa.en_texto.parentetica, '(Pérez y Gómez, 2021)');
  assert.deepEqual(apa.advertencias, []);
  const mla = (await s.llamar('generar_cita', { id, estilo: 'mla' })).json;
  assert.match(mla.referencia, /^Pérez, Juan Carlos, y Ana Gómez\. "Atención es todo lo que necesitas\." Revista de Sistemas, vol\. 12, n\.º 3, 2021, pp\. 45-67\. https:\/\/doi\.org\/10\.1000\/xyz123\.$/);
});

test('generar_cita: un título que termina en «?» no lleva punto extra (APA y MLA)', async () => {
  const c = await s.llamar('agregar_referencia', {
    titulo: '¿Dónde están los docentes?', tipo: 'articulo', anio: 2019, fuente: 'Revista de Educación', volumen: '16', paginas: '39',
    autores: [{ apellido: 'Ruiz', nombre: 'Laura' }],
  });
  const id = c.json.documento.id;
  const apa = (await s.llamar('generar_cita', { id, estilo: 'apa' })).json;
  assert.match(apa.referencia, /¿Dónde están los docentes\? Revista de Educación, 16, 39\./);
  assert.doesNotMatch(apa.referencia, /\?\./);
  const mla = (await s.llamar('generar_cita', { id, estilo: 'mla' })).json;
  assert.match(mla.referencia, /"¿Dónde están los docentes\?" Revista de Educación/);
});

test('generar_cita avisa de datos faltantes en vez de inventarlos', async () => {
  const c = await s.llamar('agregar_referencia', { titulo: 'Documento sin metadatos completos', tipo: 'articulo' });
  const r = (await s.llamar('generar_cita', { id: c.json.documento.id, estilo: 'apa' })).json;
  assert.ok(r.advertencias.length >= 2);
  assert.match(r.referencia, /\(s\. f\.\)/);
});

test('generar_bibliografia ordena alfabéticamente y falla con ids inexistentes', async () => {
  const r = await s.llamar('generar_bibliografia', { estilo: 'apa' });
  assert.equal(r.isError, false);
  const apellidos = r.json.referencias.map((x) => x.referencia.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase());
  assert.deepEqual(apellidos.map((a) => a[0]), apellidos.map((a) => a[0]).sort());
  assert.equal((await s.llamar('generar_bibliografia', { ids: [9999] })).isError, true);
});

test('ficha de lectura: guarda, y rechaza citas textuales inventadas', async () => {
  const id = (await s.llamar('buscar_documentos', { consulta: 'protocolo contexto' })).json.resultados[0].id;
  const pasaje = (await s.llamar('buscar_en_documento', { id, consulta: 'contenido no confiable' })).json.pasajes[0];
  assert.ok(pasaje);
  const falsa = await s.llamar('guardar_ficha_lectura', { id, resumen: 'Resumen de prueba suficientemente largo.', citas_textuales: [{ texto: 'Esta frase jamás aparece en el documento original', pagina: 1 }] });
  assert.equal(falsa.isError, true);
  assert.match(falsa.texto, /no aparecen en el PDF/);
  const buena = await s.llamar('guardar_ficha_lectura', {
    id, resumen: 'Resumen de prueba suficientemente largo.', problema: 'Acoplamiento entre modelo y fuentes.',
    citas_textuales: [{ texto: 'contenido no confiable', pagina: pasaje.pagina }],
  });
  assert.equal(buena.isError, false, buena.texto);
  const md = await s.client.readResource({ uri: `biblioteca://documento/${id}/ficha` });
  assert.match(md.contents[0].text, /Ficha de lectura/);
  assert.match(md.contents[0].text, /Acoplamiento/);
});

test('resources: catálogo, temas, estadísticas y ficha bibliográfica con citas', async () => {
  const cat = JSON.parse((await s.client.readResource({ uri: 'biblioteca://catalogo' })).contents[0].text);
  assert.ok(cat.length >= 5);
  const est = JSON.parse((await s.client.readResource({ uri: 'biblioteca://estadisticas' })).contents[0].text);
  assert.equal(est.total, cat.length);
  const md = (await s.client.readResource({ uri: `biblioteca://documento/${cat[0].id}` })).contents[0].text;
  assert.match(md, /APA 7/);
  await assert.rejects(s.client.readResource({ uri: 'biblioteca://documento/99999' }));
});

test('eliminar_referencia exige confirmar=true (acción destructiva)', async () => {
  const id = (await s.llamar('agregar_referencia', { titulo: 'Para borrar de prueba', tipo: 'otro' })).json.documento.id;
  assert.equal((await s.llamar('eliminar_referencia', { id })).isError, true); // sin confirmar
  assert.equal((await s.llamar('eliminar_referencia', { id, confirmar: false })).isError, true);
  const r = await s.llamar('eliminar_referencia', { id, confirmar: true });
  assert.equal(r.isError, false);
  assert.equal((await s.llamar('obtener_documento', { id })).isError, true);
});

test('actualizar_referencia y etiquetar_documento', async () => {
  const id = (await s.llamar('agregar_referencia', { titulo: 'Documento a editar', tipo: 'otro' })).json.documento.id;
  assert.equal((await s.llamar('actualizar_referencia', { id })).isError, true); // sin campos
  const u = await s.llamar('actualizar_referencia', { id, anio: 2022, fuente: 'Editorial X', estado: 'leyendo' });
  assert.equal(u.json.documento.anio, 2022);
  const t = await s.llamar('etiquetar_documento', { id, temas: ['Pruebas', 'prueba nueva'] });
  assert.deepEqual(t.json.temas, ['prueba nueva', 'pruebas']);
  assert.equal((await s.llamar('etiquetar_documento', { id: 9999, temas: ['x1'] })).isError, true);
});

test('obtener_documento con página; página inexistente da error claro', async () => {
  const id = (await s.llamar('buscar_documentos', { consulta: 'citación jurados' })).json.resultados[0].id;
  const r = await s.llamar('obtener_documento', { id, pagina: 1 });
  assert.ok(r.json.pagina.texto.length > 50);
  assert.match(r.json.pagina.aviso, /NO CONFIABLE/);
  const mala = await s.llamar('obtener_documento', { id, pagina: 99 });
  assert.equal(mala.isError, true);
});
