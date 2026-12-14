#!/usr/bin/env node
// Punto de entrada del servidor MCP por stdio (transporte local).
// IMPORTANTE: en stdio, stdout es el canal del protocolo; los logs van a stderr.
import '../core/version-node.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { construirServidor } from './build-server.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataDir = path.resolve(process.env.GESTOR_DATA_DIR || path.join(raiz, 'data'));

const { server } = construirServidor({ dataDir });
await server.connect(new StdioServerTransport());
console.error(`[gestor-tesis] servidor MCP listo (stdio). Datos en: ${dataDir}`);
