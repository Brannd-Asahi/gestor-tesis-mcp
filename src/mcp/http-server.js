#!/usr/bin/env node
// Punto de entrada del servidor MCP por HTTP (para el portal, el agente y n8n).
import '../core/version-node.js';
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iniciarMcpHttp } from './http.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataDir = path.resolve(process.env.GESTOR_DATA_DIR || path.join(raiz, 'data'));
const port = Number(process.env.MCP_HTTP_PORT || 3334);

const s = await iniciarMcpHttp({ dataDir, port });
console.log(`[gestor-tesis] servidor MCP listo (HTTP) en ${s.url}`);
console.log(`[gestor-tesis] token Bearer: ${path.join(dataDir, 'mcp-token.txt')} (o variable MCP_HTTP_TOKEN)`);
