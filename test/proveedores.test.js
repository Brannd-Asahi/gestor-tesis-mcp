// Verifica que los adaptadores de Claude y Gemini arman bien las peticiones y recorren el bucle de herramientas.
// OJO: usa servidores HTTP falsos que imitan la forma de cada API. Prueba NUESTRO código, no la API real:
// con claves reales hay que hacer además una prueba manual (ver README).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RAIZ, FIXTURES } from './helpers.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-prov-'));
process.env.GESTOR_DATA_DIR = dataDir;
const peticiones = { claude: [], gemini: [] };
let fallos503 = 0; // cuántos 503 seguidos debe devolver el Gemini falso antes de responder bien
let fake, puente, srv, base;

before(async () => {
  fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b || '{}');
      res.setHeader('content-type', 'application/json');
      if (req.url.includes('/v1/messages')) {
        peticiones.claude.push(body);
        const ult = body.messages.at(-1);
        const hayResultado = Array.isArray(ult.content) && ult.content.some((c) => c.type === 'tool_result');
        res.end(JSON.stringify(hayResultado
          ? { id: 'm2', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Respuesta final de Claude falso' }], usage: { input_tokens: 1, output_tokens: 1 } }
          : { id: 'm1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_1', name: 'buscar_documentos', input: { consulta: 'agentes' } }], usage: { input_tokens: 1, output_tokens: 1 } }));
      } else if (req.url.includes(':generateContent')) {
        peticiones.gemini.push(body);
        if (fallos503 > 0) {
          fallos503--;
          res.statusCode = 503;
          return res.end(JSON.stringify({ error: { code: 503, message: 'This model is currently experiencing high demand. Please try again later.', status: 'UNAVAILABLE' } }));
        }
        const hayResp = body.contents.some((c) => c.parts?.some((p) => p.functionResponse));
        res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: hayResp ? [{ text: 'Respuesta final de Gemini falso' }] : [{ functionCall: { name: 'buscar_documentos', args: { consulta: 'agentes' } }, thoughtSignature: 'firma-opaca' }] }, finishReason: 'STOP' }] }));
      } else { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${fake.address().port}`;
  process.env.ANTHROPIC_BASE_URL = base;
  process.env.GOOGLE_GEMINI_BASE_URL = base;

  const { PuenteMCP } = await import('../src/web/mcp-client.js');
  const { crearApp } = await import('../src/web/server.js');
  puente = new PuenteMCP({ raiz: RAIZ, dataDir });
  await puente.conectar();
  fs.copyFileSync(path.join(FIXTURES, 'demo_agentes_automatizacion.pdf'), path.join(dataDir, 'biblioteca', 'a.pdf'));
  await puente.llamar('indexar_pdf', { archivo: 'a.pdf' });
  const { app } = await crearApp({ puente });
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
});
after(async () => { srv.close(); fake.close(); await puente.cerrar(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

async function chat(proveedorYSesion) {
  const proveedor = proveedorYSesion.split('-')[0];
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mensaje: 'busca agentes', proveedor, apiKey: 'clave-falsa', sesion: 'p-' + proveedorYSesion }) });
  return (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
}

test('Claude: pide la herramienta, la ejecuta en el servidor MCP y devuelve el resultado al modelo', async () => {
  const ev = await chat('claude');
  assert.equal(ev.find((e) => e.type === 'error')?.error, undefined);
  assert.equal(ev.find((e) => e.type === 'tool_call').name, 'buscar_documentos');
  assert.ok(ev.find((e) => e.type === 'tool_result').ok);
  assert.match(ev.filter((e) => e.type === 'texto').at(-1).texto, /Claude falso/);
  const [p1, p2] = peticiones.claude;
  assert.ok(p1.tools.length >= 10 && p1.tools.every((t) => t.input_schema?.type === 'object' && t.description));
  assert.match(p1.system, /NO CONFIABLE/);
  assert.equal(p2.messages.at(-1).content[0].type, 'tool_result');
  assert.equal(p2.messages.at(-1).content[0].tool_use_id, 'toolu_1');
});

test('Gemini: functionDeclarations con esquema JSON y functionResponse con el nombre correcto', async () => {
  const ev = await chat('gemini');
  assert.equal(ev.find((e) => e.type === 'error')?.error, undefined);
  assert.equal(ev.find((e) => e.type === 'tool_call').name, 'buscar_documentos');
  assert.match(ev.filter((e) => e.type === 'texto').at(-1).texto, /Gemini falso/);
  const [p1, p2] = peticiones.gemini;
  const decl = p1.tools[0].functionDeclarations;
  assert.ok(decl.length >= 10 && decl.every((d) => d.name && (d.parametersJsonSchema || d.parameters)));
  const fr = p2.contents.at(-1).parts[0].functionResponse;
  assert.equal(fr.name, 'buscar_documentos');
  const modelo = p2.contents.find((c) => c.role === 'model');
  assert.equal(modelo.parts[0].thoughtSignature, 'firma-opaca', 'se devuelven intactas las partes del modelo (firma de razonamiento)');
});

test('Gemini: un 503 pasajero se reintenta solo, sin que el usuario vea el error', async () => {
  process.env.GEMINI_ESPERA_MS = '10'; // sin esperas reales en la prueba
  const antes = peticiones.gemini.length;
  fallos503 = 2; // los dos primeros intentos fallan
  const ev = await chat('gemini-503');
  assert.equal(fallos503, 0, 'se agotaron los 503 simulados');
  assert.ok(peticiones.gemini.length - antes >= 3, 'hubo al menos 3 intentos');
  assert.ok(!ev.some((e) => e.type === 'error'), `no debería llegar error al usuario: ${JSON.stringify(ev.filter((e) => e.type === 'error'))}`);
  assert.match(ev.filter((e) => e.type === 'texto').at(-1).texto, /Gemini falso/);
  delete process.env.GEMINI_ESPERA_MS;
});

test('Gemini: si el 503 no se va, el usuario ve un mensaje claro y no el volcado de la API', async () => {
  process.env.GEMINI_ESPERA_MS = '10';
  fallos503 = 99;
  const ev = await chat('gemini-503b');
  const err = ev.find((e) => e.type === 'error');
  assert.ok(err, 'debe llegar un error al usuario');
  assert.match(err.error, /saturado ahora mismo \(503\)/);
  fallos503 = 0;
  delete process.env.GEMINI_ESPERA_MS;
});
