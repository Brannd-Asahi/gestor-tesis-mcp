import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES = path.join(RAIZ, 'test', 'fixtures');

/** Levanta el servidor MCP REAL como proceso hijo (stdio) y devuelve un cliente conectado. */
export async function conectarServidor() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-test-'));
  fs.mkdirSync(path.join(dataDir, 'biblioteca'), { recursive: true });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(RAIZ, 'src', 'mcp', 'server.js')],
    env: { ...process.env, GESTOR_DATA_DIR: dataDir },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  return {
    client, dataDir,
    copiarPdf(nombre) { fs.copyFileSync(path.join(FIXTURES, nombre), path.join(dataDir, 'biblioteca', nombre)); },
    async llamar(name, args = {}) {
      const r = await client.callTool({ name, arguments: args });
      const texto = r.content?.[0]?.text ?? '';
      let json = null;
      try { json = JSON.parse(texto); } catch {}
      return { isError: Boolean(r.isError), texto, json };
    },
    async cerrar() { await client.close(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); },
  };
}
