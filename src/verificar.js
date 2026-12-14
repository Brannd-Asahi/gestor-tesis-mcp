// Revisión rápida antes de presentar: npm run verificar
import './core/version-node.js';
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PuenteMCP } from './web/mcp-client.js';
import { iniciarMcpHttp } from './mcp/http.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.GESTOR_DATA_DIR || path.join(raiz, 'data'));
const ok = (m) => console.log(`  ✓ ${m}`);
const mal = (m) => (console.log(`  ✗ ${m}`), (fallos += 1));
const aviso = (m) => console.log(`  ! ${m}`);
let fallos = 0;

console.log('\nVerificación del gestor de tesis\n');
ok(`Node ${process.versions.node}`);
const puente = new PuenteMCP({ raiz, dataDir });
try {
  await puente.conectar();
  const cat = await puente.catalogo();
  const fijos = cat.resources.filter((r) => !r.uri.includes('/documento/')).length;
  ok(`Servidor MCP responde: ${cat.tools.length} tools, ${fijos} resources + ${cat.resourceTemplates.length} plantillas, ${cat.prompts.length} prompts`);
  const est = (await puente.llamar('resumen_biblioteca', {}, 'verificar')).json;
  if (est.total > 0) ok(`Biblioteca: ${est.total} documentos (${est.con_pdf} con PDF, ${est.con_ficha} con ficha)`);
  else aviso('La biblioteca está vacía (normal en una instalación nueva: sube tus PDF desde el portal)');
  const b = (await puente.llamar('buscar_documentos', { consulta: 'agentes', limite: 3 }, 'verificar')).json;
  if (b?.total > 0) ok(`Búsqueda en texto completo funciona («agentes» → ${b.total} resultado/s)`);
  else aviso('La búsqueda de prueba «agentes» no devolvió nada (normal si la biblioteca está vacía)');
  const c = est.total ? (await puente.llamar('generar_cita', { id: (await puente.llamar('listar_documentos', {}, 'verificar')).json.grupos[0].documentos[0].id, estilo: 'apa' }, 'verificar')).json : null;
  if (c) ok(`Citas funcionan: ${c.referencia.slice(0, 70)}…`);
} catch (e) {
  mal(`El servidor MCP no arrancó: ${e.message}`);
} finally {
  await puente.cerrar();
}
try {
  const h = await iniciarMcpHttp({ dataDir, port: 0 });
  const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const cuerpo = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const sin = await fetch(h.url, { method: 'POST', headers: H, body: cuerpo });
  const con = await fetch(h.url, { method: 'POST', headers: { ...H, Authorization: `Bearer ${h.token}` }, body: cuerpo });
  const n = (await con.json()).result?.tools?.length;
  sin.status === 401 && con.status === 200 && n ? ok(`Servidor MCP por HTTP: ${n} tools con token; sin token responde 401`) : mal(`HTTP MCP inesperado (sin token ${sin.status}, con token ${con.status})`);
  await h.cerrar();
} catch (e) {
  mal(`El servidor MCP por HTTP no arrancó: ${e.message}`);
}
console.log('');
const hayGemini = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
const hayClaude = Boolean(process.env.ANTHROPIC_API_KEY);
if (hayGemini) ok('Clave de Gemini encontrada en .env');
if (hayClaude) ok('Clave de Claude encontrada en .env');
if (hayGemini || hayClaude) ok(`El asistente y el agente usarán ${hayGemini ? 'Gemini' : 'Claude'} (basta con una clave)`);
else aviso('Sin claves de modelo en .env: el asistente funcionará en modo «Simulado». Pon GEMINI_API_KEY o ANTHROPIC_API_KEY, o pega la clave en la pestaña Asistente');
console.log(fallos ? `\nHay ${fallos} problema(s). Corrígelos y vuelve a ejecutar: npm run verificar\n` : '\nTodo listo. Arranca con: npm start\n');
process.exit(fallos ? 1 : 0);
