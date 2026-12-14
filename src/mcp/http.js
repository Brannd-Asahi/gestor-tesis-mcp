// Transporte HTTP del servidor MCP (Streamable HTTP, modo sin estado).
// Lo usan el portal web, el agente y n8n. Claude Desktop sigue usando stdio (server.js).
// Controles: solo 127.0.0.1, validación de Host (anti DNS-rebinding) y token Bearer obligatorio.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { abrirDB } from '../core/db.js';
import { construirServidor } from './build-server.js';

/** Devuelve el token de acceso: variable de entorno o, si no hay, uno generado y guardado en data/. */
export function obtenerToken(dataDir) {
  if (process.env.MCP_HTTP_TOKEN && process.env.MCP_HTTP_TOKEN.length >= 16) return process.env.MCP_HTTP_TOKEN;
  const f = path.join(dataDir, 'mcp-token.txt');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const t = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(f, t + '\n', { mode: 0o600 });
  return t;
}

const iguales = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function iniciarMcpHttp({ dataDir, port = 3334, host = '127.0.0.1', token, bib } = {}) {
  const tok = token ?? obtenerToken(dataDir);
  const biblioteca = bib ?? abrirDB(dataDir);
  const app = createMcpExpressApp({ host });

  // Sin token válido no se llega al protocolo.
  app.use('/mcp', (req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    if (!m || !iguales(m[1], tok)) {
      res.status(401).set('WWW-Authenticate', 'Bearer').json({ jsonrpc: '2.0', error: { code: -32001, message: 'No autorizado: falta o es inválido el token Bearer.' }, id: null });
      return;
    }
    next();
  });

  app.post('/mcp', async (req, res) => {
    // Modo sin estado: un servidor y un transporte por petición; la base de datos se comparte.
    const { server } = construirServidor({ dataDir, bib: biblioteca });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('[mcp-http] error:', e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error interno del servidor MCP' }, id: null });
    }
  });
  const noPermitido = (req, res) =>
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido: este servidor MCP solo acepta POST (modo sin estado).' }, id: null });
  app.get('/mcp', noPermitido);
  app.delete('/mcp', noPermitido);
  app.get('/salud', (req, res) => res.json({ ok: true, servidor: 'gestor-tesis', transporte: 'streamable-http' }));

  const http = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on('error', reject);
  });
  const puertoReal = http.address().port;
  return {
    url: `http://${host}:${puertoReal}/mcp`,
    token: tok,
    bib: biblioteca,
    cerrar: () =>
      new Promise((r) =>
        http.close(() => {
          if (!bib) biblioteca.cerrar(); // libera el archivo .db (en Windows bloquea el borrado)
          r();
        }),
      ),
  };
}
