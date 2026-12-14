// Cliente MCP del backend (capa 3). Lanza el servidor MCP como proceso hijo por stdio y
// habla el protocolo real con él. TODA operación sobre la biblioteca pasa por aquí.
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const MAX_LOG = 200;

export class PuenteMCP extends EventEmitter {
  /** transporte: 'stdio' (proceso hijo) o 'http' (servidor MCP por HTTP: { url, token }). */
  constructor({ raiz, dataDir, transporte = 'stdio', url, token }) {
    super();
    this.raiz = raiz;
    this.dataDir = dataDir;
    this.transporte = transporte;
    this.url = url;
    this.token = token;
    this.client = null;
    this.conectado = false;
    this.log = [];
    this.seq = 0;
    this.tools = [];
  }

  async conectar() {
    const transport =
      this.transporte === 'http'
        ? new StreamableHTTPClientTransport(new URL(this.url), { requestInit: { headers: { Authorization: `Bearer ${this.token}` } } })
        : new StdioClientTransport({
            command: process.execPath,
            args: [path.join(this.raiz, 'src', 'mcp', 'server.js')],
            env: { ...process.env, GESTOR_DATA_DIR: this.dataDir },
            stderr: 'inherit',
          });
    this.client = new Client({ name: 'gestor-tesis-backend', version: '1.0.0' });
    transport.onclose = () => {
      this.conectado = false;
      console.error('[mcp] conexión con el servidor cerrada');
    };
    await this.client.connect(transport);
    this.conectado = true;
    this.tools = (await this.client.listTools()).tools;
    console.log(`[mcp] conectado al servidor MCP por ${this.transporte}: ${this.tools.length} tools`);
  }

  async cerrar() {
    await this.client?.close().catch(() => {});
  }

  _registrar(entrada) {
    this.log.push(entrada);
    if (this.log.length > MAX_LOG) this.log.shift();
    this.emit('evento', entrada);
  }

  /** Ejecuta una tool MCP y registra la llamada (nombre, argumentos, duración, resultado). */
  async llamar(name, args = {}, origen = 'ui') {
    if (!this.conectado) throw new Error('El servidor MCP no está conectado.');
    const id = ++this.seq;
    const t0 = Date.now();
    this._registrar({ id, tipo: 'tool', fase: 'inicio', name, args, origen, ts: new Date().toISOString() });
    try {
      const r = await this.client.callTool({ name, arguments: args });
      const texto = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      let json = null;
      try {
        json = JSON.parse(texto);
      } catch {}
      const res = { isError: Boolean(r.isError), texto, json };
      this._registrar({ id, tipo: 'tool', fase: 'fin', name, origen, ms: Date.now() - t0, ok: !res.isError, resumen: texto.slice(0, 240) });
      return res;
    } catch (e) {
      this._registrar({ id, tipo: 'tool', fase: 'fin', name, origen, ms: Date.now() - t0, ok: false, resumen: e.message });
      throw e;
    }
  }

  async leerRecurso(uri, origen = 'ui') {
    if (!this.conectado) throw new Error('El servidor MCP no está conectado.');
    const id = ++this.seq;
    const t0 = Date.now();
    this._registrar({ id, tipo: 'resource', fase: 'inicio', name: uri, origen, ts: new Date().toISOString() });
    try {
      const r = await this.client.readResource({ uri });
      const texto = r.contents.map((c) => c.text ?? '').join('\n');
      this._registrar({ id, tipo: 'resource', fase: 'fin', name: uri, origen, ms: Date.now() - t0, ok: true, resumen: texto.slice(0, 240) });
      return texto;
    } catch (e) {
      this._registrar({ id, tipo: 'resource', fase: 'fin', name: uri, origen, ms: Date.now() - t0, ok: false, resumen: e.message });
      throw e;
    }
  }

  async catalogo() {
    const [resources, templates, prompts] = await Promise.all([
      this.client.listResources(),
      this.client.listResourceTemplates(),
      this.client.listPrompts(),
    ]);
    return { tools: this.tools, resources: resources.resources, resourceTemplates: templates.resourceTemplates, prompts: prompts.prompts };
  }
}
