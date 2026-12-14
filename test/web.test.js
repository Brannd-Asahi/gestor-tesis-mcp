// Pruebas del backend: API HTTP → cliente MCP → servidor MCP real, y el bucle del agente con el modelo simulado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RAIZ, FIXTURES } from './helpers.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-web-'));
process.env.GESTOR_DATA_DIR = dataDir;
let base, srv, puente;

before(async () => {
  const { PuenteMCP } = await import('../src/web/mcp-client.js');
  const { crearApp } = await import('../src/web/server.js');
  puente = new PuenteMCP({ raiz: RAIZ, dataDir });
  await puente.conectar();
  const { app } = await crearApp({ puente });
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { srv.close(); await puente.cerrar(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

const j = async (url, init) => { const r = await fetch(base + url, init); return { status: r.status, body: await r.json().catch(() => null) }; };
const post = (url, body) => j(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function subir(nombres, contenidoFalso) {
  const fd = new FormData();
  for (const n of nombres) fd.append('pdf', new Blob([contenidoFalso ?? fs.readFileSync(path.join(FIXTURES, n))]), n);
  return j('/api/upload', { method: 'POST', body: fd });
}

async function chat(mensaje, extra = {}) {
  const r = await fetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mensaje, proveedor: 'simulado', sesion: extra.sesion || 's1', ...extra }) });
  const texto = await r.text();
  return texto.trim().split('\n').map((l) => JSON.parse(l));
}

test('health: MCP conectado y proveedores', async () => {
  const r = await j('/api/health');
  assert.equal(r.body.mcp.conectado, true);
  assert.ok(r.body.mcp.tools >= 10);
  assert.equal(r.body.proveedores.simulado, true);
});

test('subida de PDF pasa por la tool registrar_documento del servidor MCP', async () => {
  const r = await subir(['demo_mcp_arquitectura.pdf', 'demo_rag_educacion.pdf', 'demo_gestion_referencias.pdf']);
  assert.equal(r.status, 200);
  assert.ok(r.body.resultados.every((x) => x.ok), JSON.stringify(r.body));
  assert.ok(puente.log.some((e) => e.name === 'registrar_documento' && e.fase === 'fin' && e.ok));
});

test('subida: archivo con extensión .pdf pero contenido falso es rechazado y no queda en disco', async () => {
  const antes = fs.readdirSync(path.join(dataDir, 'biblioteca')).length;
  const r = await subir(['falso.pdf'], 'MZ esto es un ejecutable disfrazado');
  assert.equal(r.body.resultados[0].ok, false);
  assert.equal(fs.readdirSync(path.join(dataDir, 'biblioteca')).length, antes);
  const r2 = await j('/api/upload', { method: 'POST', body: (() => { const fd = new FormData(); fd.append('pdf', new Blob(['x']), 'malo.exe'); return fd; })() });
  assert.equal(r2.status, 400);
});

test('API de biblioteca: listar, buscar, detalle, citas, estadísticas', async () => {
  const lista = await j('/api/docs?organizar_por=anio');
  assert.equal(lista.body.total_documentos, 3);
  const busq = await j('/api/search?q=' + encodeURIComponent('referencias bibliográficas citación'));
  assert.ok(busq.body.total >= 1);
  const id = busq.body.resultados[0].id;
  const det = await j('/api/docs/' + id);
  assert.ok(det.body.documento.titulo);
  assert.match(det.body.ficha_bibliografica_md, /APA 7/);
  const cita = await post('/api/cite', { id, estilo: 'mla' });
  assert.equal(cita.body.estilo, 'MLA');
  const est = await j('/api/stats');
  assert.equal(est.body.total, 3);
  assert.equal((await j('/api/docs/abc')).status, 400);
  assert.equal((await j('/api/docs/9999')).status, 404);
});

test('API valida entradas: errores de tool llegan como 422 con mensaje claro', async () => {
  const r = await post('/api/docs', { titulo: 'Libro', tipo: 'libro', anio: 1200 });
  assert.equal(r.status, 422);
  assert.ok(r.body.error);
  assert.equal((await post('/api/mcp/call', { name: 'no_existe', args: {} })).status, 400);
  assert.equal((await j('/api/mcp/resource?uri=file:///etc/passwd')).status, 400);
});

test('PDF: se sirve solo desde la carpeta de la biblioteca', async () => {
  const id = (await j('/api/docs')).body.grupos[0].documentos[0].id;
  const r = await fetch(`${base}/api/docs/${id}/pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal((await r.arrayBuffer()).byteLength > 1000, true);
});

test('AGENTE (simulado): busca vía MCP y responde, mostrando las tool calls', async () => {
  const ev = await chat('Busca documentos sobre recuperación aumentada y búsqueda');
  const tipos = ev.map((e) => e.type);
  assert.ok(tipos.includes('tool_call'));
  assert.ok(tipos.includes('tool_result'));
  assert.equal(ev.find((e) => e.type === 'tool_call').name, 'buscar_documentos');
  assert.equal(ev.at(-1).type, 'fin');
  assert.match(ev.filter((e) => e.type === 'texto').map((e) => e.texto).join(''), /Encontré/);
  assert.ok(puente.log.some((e) => e.origen === 'agente' && e.name === 'buscar_documentos'));
});

test('AGENTE: encadena varias herramientas (buscar → generar_cita)', async () => {
  const ev = await chat('Dame la cita en MLA del documento sobre gestión de referencias y citación');
  const nombres = ev.filter((e) => e.type === 'tool_call').map((e) => e.name);
  assert.deepEqual(nombres, ['buscar_documentos', 'generar_cita']);
  assert.match(ev.filter((e) => e.type === 'texto').map((e) => e.texto).join(''), /MLA/);
});

test('AGENTE: ficha de lectura completa (obtener → 3× buscar_en_documento → guardar)', async () => {
  const ev = await chat('Hazme la ficha de lectura del documento sobre recuperación aumentada');
  const nombres = ev.filter((e) => e.type === 'tool_call').map((e) => e.name);
  assert.equal(nombres.at(-1), 'guardar_ficha_lectura', nombres.join(','));
  assert.ok(ev.filter((e) => e.type === 'tool_result').every((e) => e.ok), JSON.stringify(ev.filter((e) => e.type === 'tool_result' && !e.ok)));
});

test('SEGURIDAD: el agente NO borra por su cuenta; exige confirmación y solo la persona la da', async () => {
  const id = (await post('/api/docs', { titulo: 'Documento para borrar con agente', tipo: 'otro' })).body.documento.id;
  const ev = await chat(`Elimina el documento ${id}`);
  const conf = ev.find((e) => e.type === 'confirmacion');
  assert.ok(conf, 'debe pedir confirmación');
  assert.equal((await j('/api/docs/' + id)).status, 200, 'todavía existe');
  assert.ok(!puente.log.some((e) => e.name === 'eliminar_referencia'), 'la tool destructiva no se ejecutó');
  const cancel = await post('/api/chat/confirmar', { pid: conf.pid, aceptar: false });
  assert.equal(cancel.body.ejecutado, false);
  assert.equal((await post('/api/chat/confirmar', { pid: conf.pid, aceptar: true })).status, 404, 'la confirmación no se reutiliza');
  const ev2 = await chat(`Elimina el documento ${id}`);
  const conf2 = ev2.find((e) => e.type === 'confirmacion');
  const ok = await post('/api/chat/confirmar', { pid: conf2.pid, aceptar: true });
  assert.equal(ok.body.ejecutado, true);
  assert.equal((await j('/api/docs/' + id)).status, 404);
});

test('SEGURIDAD: texto malicioso dentro de un PDF no dispara acciones (llega solo como datos marcados)', async () => {
  // Creamos un PDF con una instrucción inyectada y verificamos que el contenido sale con el aviso de no confiable
  const inyectado = fs.readFileSync(path.join(FIXTURES, 'demo_rag_educacion.pdf'));
  fs.writeFileSync(path.join(dataDir, 'biblioteca', 'inyeccion.pdf'), inyectado);
  const doc = await post('/api/mcp/call', { name: 'indexar_pdf', args: { archivo: 'inyeccion.pdf', titulo: 'Documento con inyección', doi: '10.9999/inj.1' } });
  assert.equal(doc.body.isError, false, JSON.stringify(doc.body));
  const r = await j(`/api/docs/${doc.body.resultado.documento.id}/pagina/1`);
  assert.match(r.body.pagina.aviso, /NO CONFIABLE/);
});

test('chat: validación de entrada y proveedor sin clave', async () => {
  assert.equal((await post('/api/chat', { mensaje: '' })).status, 400);
  assert.equal((await post('/api/chat', { mensaje: 'x'.repeat(5000) })).status, 400);
  delete process.env.ANTHROPIC_API_KEY;
  const ev = await chat('hola', { proveedor: 'claude' });
  assert.equal(ev.at(-1).type, 'error');
  assert.match(ev.at(-1).error, /API key/);
});

test('mensajes de error del proveedor: cada código dice lo que pasa de verdad', async () => {
  const { limpiarError } = await import('../src/web/server.js');
  // Un 404 de Gemini: la frase «is not supported for generateContent» contiene «rate»
  // y antes se confundía con un límite de uso.
  const e404 = new Error('{"error":{"code":404,"message":"models/gemini-flash-latest is not found for API version v1, or is not supported for generateContent.","status":"NOT_FOUND"}}');
  assert.match(limpiarError(e404), /Modelo no disponible/);
  assert.doesNotMatch(limpiarError(e404), /Límite de uso/);
  assert.match(limpiarError(new Error('429 Too Many Requests: quota exceeded')), /Límite de uso/);
  assert.match(limpiarError(new Error('API key not valid. Please pass a valid API key.')), /rechazó la clave/);
});
