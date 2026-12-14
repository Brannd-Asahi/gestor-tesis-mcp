// El agente Python habla MCP por HTTP de verdad; el MODELO se simula con un servidor falso
// (no se prueban las API reales de Gemini ni de Claude: eso solo se puede verificar con una clave real).
// Cada prueba fija PROVEEDOR para no depender de las claves que haya en el .env del proyecto.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import { FIXTURES, RAIZ } from './helpers.js';

// En Windows el comando suele ser «python» o «py»; en Linux/macOS, «python3».
const PY = ['python3', 'python', 'py'].find((c) => { const r = spawnSync(c, ['--version'], { encoding: 'utf8' }); return r.status === 0 && /Python 3/.test((r.stdout || '') + (r.stderr || '')); });
const tienePython = Boolean(PY);
const AGENTE = path.join(RAIZ, 'agente_python', 'agente.py');

async function entorno(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-py-'));
  fs.mkdirSync(path.join(dataDir, 'biblioteca'));
  fs.copyFileSync(path.join(FIXTURES, 'demo_mcp_arquitectura.pdf'), path.join(dataDir, 'biblioteca', 'a.pdf'));
  const { iniciarMcpHttp } = await import('../src/mcp/http.js');
  const s = await iniciarMcpHttp({ dataDir, port: 0 });
  await fetch(s.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${s.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'indexar_pdf', arguments: { archivo: 'a.pdf' } } }) });
  t.after(async () => { await s.cerrar(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  return { s, dataDir };
}
const correr = (args, env) => new Promise((resolve) => {
  const p = spawn(PY, ['-I', AGENTE, ...args], { env: { ...process.env, ...env } });
  let out = '', err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  p.on('close', (code) => resolve({ code, out, err }));
});

test('agente Python: --probar se conecta por HTTP con el token', { skip: !tienePython }, async (t) => {
  const { s } = await entorno(t);
  const ok = await correr(['--probar'], { MCP_URL: s.url, MCP_HTTP_TOKEN: s.token });
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /Conexión MCP correcta: \d+ herramientas/);
  assert.match(ok.out, /1 documento/);
  const mal = await correr(['--probar'], { MCP_URL: s.url, MCP_HTTP_TOKEN: 'x'.repeat(40) });
  assert.notEqual(mal.code, 0);
  assert.match(mal.err, /401|token inválido/);
});

test('agente Python: bucle Gemini↔MCP (modelo simulado), devolviendo las partes tal cual', { skip: !tienePython }, async (t) => {
  const { s } = await entorno(t);
  const vistos = [];
  const falso = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const cuerpo = JSON.parse(b);
      vistos.push({ ruta: req.url, cuerpo, clave: req.headers['x-goog-api-key'] });
      res.setHeader('content-type', 'application/json');
      const parts =
        vistos.length === 1
          ? [{ text: 'Voy a mirar.', thought: true }, { functionCall: { name: 'buscar_documentos', args: { consulta: 'protocolo de contexto' } }, thoughtSignature: 'firma' }]
          : [{ text: 'Encontré un documento sobre MCP en tu biblioteca.' }];
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }));
    });
  });
  await new Promise((r) => falso.listen(0, '127.0.0.1', r));
  t.after(() => falso.close());
  const r = await correr(['¿Qué hay sobre MCP?'], {
    MCP_URL: s.url,
    MCP_HTTP_TOKEN: s.token,
    PROVEEDOR: 'gemini',
    GEMINI_API_KEY: 'clave-falsa',
    GEMINI_BASE_URL: `http://127.0.0.1:${falso.address().port}`,
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Encontré un documento sobre MCP/);
  assert.match(r.out, /Herramientas MCP consultadas: buscar_documentos/);
  // la clave viaja en la cabecera, no en la URL
  assert.equal(vistos[0].clave, 'clave-falsa');
  assert.ok(!vistos[0].ruta.includes('clave-falsa'));
  // el modelo recibió el resultado REAL de la herramienta del servidor MCP
  const ultimo = vistos.at(-1).cuerpo.contents.at(-1).parts[0].functionResponse;
  assert.equal(ultimo.name, 'buscar_documentos');
  assert.match(JSON.stringify(ultimo.response), /resultados/);
  // y la respuesta anterior del modelo volvió tal cual (los modelos con razonamiento lo exigen)
  assert.equal(vistos.at(-1).cuerpo.contents.at(-2).parts[1].thoughtSignature, 'firma');
  // nunca se le ofreció eliminar_referencia
  const nombres = vistos[0].cuerpo.tools[0].functionDeclarations.map((x) => x.name);
  assert.ok(!nombres.includes('eliminar_referencia'));
  assert.ok(nombres.includes('generar_referencia'));
});

test('agente Python: bucle modelo↔MCP (modelo simulado), sin exponer la herramienta destructiva', { skip: !tienePython }, async (t) => {
  const { s } = await entorno(t);
  const vistos = [];
  const falso = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const cuerpo = JSON.parse(b);
      vistos.push(cuerpo);
      res.setHeader('content-type', 'application/json');
      const ultimo = cuerpo.messages.at(-1);
      if (Array.isArray(ultimo.content) && ultimo.content[0]?.type === 'tool_result') {
        return res.end(JSON.stringify({ content: [{ type: 'text', text: 'Encontré un documento sobre MCP en tu biblioteca.' }], stop_reason: 'end_turn' }));
      }
      res.end(JSON.stringify({ content: [{ type: 'tool_use', id: 'tu_1', name: 'buscar_documentos', input: { consulta: 'protocolo de contexto' } }], stop_reason: 'tool_use' }));
    });
  });
  await new Promise((r) => falso.listen(0, '127.0.0.1', r));
  t.after(() => falso.close());
  const r = await correr(['¿Qué hay sobre MCP?'], { MCP_URL: s.url, MCP_HTTP_TOKEN: s.token, PROVEEDOR: 'claude', ANTHROPIC_API_KEY: 'clave-falsa', ANTHROPIC_BASE_URL: `http://127.0.0.1:${falso.address().port}` });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Encontré un documento sobre MCP/);
  assert.match(r.out, /Herramientas MCP consultadas: buscar_documentos/);
  // el modelo recibió el resultado REAL de la herramienta del servidor MCP
  const conResultado = vistos.at(-1).messages.at(-1).content[0].content;
  assert.match(conResultado, /resultados/);
  // y nunca se le ofreció eliminar_referencia
  assert.ok(!vistos[0].tools.some((x) => x.name === 'eliminar_referencia'));
  assert.ok(vistos[0].tools.some((x) => x.name === 'generar_referencia'));
});
