// Backend (capa 2): API para la interfaz. No toca la base de datos: todo pasa por el cliente MCP.
import '../core/version-node.js';
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import multer from 'multer';
import { PuenteMCP } from './mcp-client.js';
import { iniciarMcpHttp, obtenerToken } from '../mcp/http.js';
import { ejecutarTurno, Sesiones } from './agent.js';
import { crearProveedor, proveedoresDisponibles } from './llm/index.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataDir = path.resolve(process.env.GESTOR_DATA_DIR || path.join(raiz, 'data'));
const dirBib = path.join(dataDir, 'biblioteca');
fs.mkdirSync(dirBib, { recursive: true });

export async function crearApp({ puente: puenteExterno } = {}) {
  let mcpHttp = null;
  let puente = puenteExterno;
  if (!puente) {
    // Por defecto el portal habla con el servidor MCP por HTTP (como pide la arquitectura del caso).
    // MCP_TRANSPORT=stdio lo lanza como proceso hijo (modo de respaldo).
    if (process.env.MCP_TRANSPORT === 'stdio') {
      puente = new PuenteMCP({ raiz, dataDir });
    } else {
      const port = Number(process.env.MCP_HTTP_PORT || 3334);
      try {
        mcpHttp = await iniciarMcpHttp({ dataDir, port });
        puente = new PuenteMCP({ raiz, dataDir, transporte: 'http', url: mcpHttp.url, token: mcpHttp.token });
      } catch (e) {
        if (e.code !== 'EADDRINUSE') throw e;
        // Ya hay un servidor MCP HTTP en ese puerto (p. ej. `npm run mcp:http`): nos conectamos a él.
        console.log(`[mcp] el puerto ${port} ya está en uso: usando el servidor MCP HTTP existente.`);
        puente = new PuenteMCP({ raiz, dataDir, transporte: 'http', url: `http://127.0.0.1:${port}/mcp`, token: obtenerToken(dataDir) });
      }
    }
    await puente.conectar();
    if (mcpHttp) {
      const cerrarCliente = puente.cerrar.bind(puente);
      puente.cerrar = async () => (await cerrarCliente(), await mcpHttp.cerrar());
    }
  }
  const sesiones = new Sesiones();
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; object-src 'self'");
    next();
  });
  app.use(express.static(path.join(raiz, 'public')));

  const h = (fn) => (req, res) =>
    Promise.resolve(fn(req, res)).catch((e) => {
      console.error('[api]', req.method, req.path, e.message);
      res.status(e.status || 500).json({ error: e.message });
    });
  const idParam = (req) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error('id inválido'), { status: 400 });
    return n;
  };
  // Llama una tool y responde con su JSON; los errores de la tool (validación) son 422.
  const viaTool = async (res, name, args, origen = 'ui') => {
    const r = await puente.llamar(name, args, origen);
    if (r.isError) return res.status(422).json({ error: r.texto.replace(/^Error:\s*/, ''), detalle: r.texto });
    res.json(r.json ?? { texto: r.texto });
  };

  // ------------------------------------------------------------ estado y descubrimiento MCP
  app.get('/api/health', (req, res) => {
    res.json({ mcp: { conectado: puente.conectado, tools: puente.tools.length }, proveedores: proveedoresDisponibles(), modelos: { claude: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5', gemini: process.env.GEMINI_MODEL || 'gemini-flash-latest' } });
  });
  app.get('/api/mcp/catalogo', h(async (req, res) => res.json(await puente.catalogo())));
  app.get('/api/mcp/log', (req, res) => res.json(puente.log.slice(-100)));
  app.get('/api/mcp/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const f = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    puente.on('evento', f);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => (puente.off('evento', f), clearInterval(ping)));
  });
  // Laboratorio: llamada directa a cualquier tool (validada por el propio servidor MCP)
  app.post('/api/mcp/call', h(async (req, res) => {
    const { name, args } = req.body || {};
    if (typeof name !== 'string' || !puente.tools.some((t) => t.name === name)) return res.status(400).json({ error: 'Tool desconocida' });
    const r = await puente.llamar(name, args && typeof args === 'object' ? args : {}, 'laboratorio');
    res.json({ isError: r.isError, resultado: r.json ?? r.texto });
  }));
  app.get('/api/mcp/resource', h(async (req, res) => {
    const uri = String(req.query.uri || '');
    if (!uri.startsWith('biblioteca://')) return res.status(400).json({ error: 'URI no permitida' });
    try {
      res.json({ uri, texto: await puente.leerRecurso(uri) });
    } catch (e) {
      res.status(404).json({ error: e.message });
    }
  }));

  // ------------------------------------------------------------ biblioteca (cada ruta = una tool MCP)
  app.get('/api/docs', h((req, res) => {
    const q = req.query;
    const num = (v) => (v ? Number(v) : undefined);
    const args = { organizar_por: q.organizar_por || 'titulo' };
    for (const k of ['tema', 'autor', 'tipo', 'estado', 'carpeta']) if (q[k]) args[k] = String(q[k]);
    if (q.anio_desde) args.anio_desde = num(q.anio_desde);
    if (q.anio_hasta) args.anio_hasta = num(q.anio_hasta);
    return viaTool(res, 'listar_documentos', args);
  }));
  app.get('/api/search', h((req, res) => {
    const q = req.query;
    const args = { consulta: String(q.q || ''), limite: q.limite ? Number(q.limite) : 10 };
    for (const k of ['tema', 'autor', 'carpeta']) if (q[k]) args[k] = String(q[k]);
    if (q.anio_desde) args.anio_desde = Number(q.anio_desde);
    if (q.anio_hasta) args.anio_hasta = Number(q.anio_hasta);
    return viaTool(res, 'buscar_documentos', args);
  }));
  app.get('/api/stats', h((req, res) => viaTool(res, 'resumen_biblioteca', {})));
  app.get('/api/docs/:id', h(async (req, res) => {
    const id = idParam(req);
    const r = await puente.llamar('obtener_documento', { id });
    if (r.isError) return res.status(404).json({ error: r.texto.replace(/^Error:\s*/, '') });
    const [ficha, md] = await Promise.all([puente.leerRecurso(`biblioteca://documento/${id}/ficha`), puente.leerRecurso(`biblioteca://documento/${id}`)]);
    res.json({ documento: r.json, ficha_md: ficha, ficha_bibliografica_md: md });
  }));
  app.get('/api/docs/:id/pagina/:n', h((req, res) => viaTool(res, 'obtener_documento', { id: idParam(req), pagina: Number(req.params.n) })));
  app.get('/api/docs/:id/pdf', h(async (req, res) => {
    const r = await puente.llamar('obtener_documento', { id: idParam(req) });
    if (r.isError || !r.json.archivo) return res.status(404).json({ error: 'Sin PDF' });
    const ruta = path.resolve(dirBib, r.json.archivo);
    if (!ruta.startsWith(path.resolve(dirBib) + path.sep) || !fs.existsSync(ruta)) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    fs.createReadStream(ruta).pipe(res);
  }));
  app.post('/api/docs', h((req, res) => viaTool(res, 'agregar_referencia', req.body || {})));
  app.patch('/api/docs/:id', h((req, res) => viaTool(res, 'actualizar_referencia', { ...(req.body || {}), id: idParam(req) })));
  app.post('/api/docs/:id/doi', h((req, res) => viaTool(res, 'completar_desde_doi', { id: idParam(req), ...(req.body?.doi ? { doi: String(req.body.doi) } : {}) })));
  app.post('/api/docs/:id/ficha-auto', h((req, res) => viaTool(res, 'crear_ficha', { id_documento: idParam(req), sobrescribir: req.body?.sobrescribir === true })));
  app.post('/api/docs/:id/temas', h((req, res) => viaTool(res, 'etiquetar_documento', { id: idParam(req), temas: req.body?.temas })));
  // Eliminar desde la UI: la persona hace clic en un diálogo de confirmación = confirmación humana explícita
  app.delete('/api/docs/:id', h((req, res) => viaTool(res, 'eliminar_referencia', { id: idParam(req), confirmar: true })));
  app.put('/api/docs/:id/ficha', h((req, res) => viaTool(res, 'guardar_ficha_lectura', { ...(req.body || {}), id: idParam(req) })));
  app.post('/api/cite', h((req, res) => viaTool(res, 'generar_cita', { id: Number(req.body?.id), estilo: req.body?.estilo || 'apa', idioma: req.body?.idioma || 'es' })));
  app.post('/api/bibliography', h((req, res) => viaTool(res, 'generar_bibliografia', { ids: req.body?.ids, tema: req.body?.tema, estilo: req.body?.estilo || 'apa', idioma: req.body?.idioma || 'es' })));

  // ------------------------------------------------------------ subida de PDF → registrar_documento (MCP)
  const subida = multer({
    storage: multer.diskStorage({
      destination: dirBib,
      filename: (req, file, cb) => {
        const base = path.basename(file.originalname, path.extname(file.originalname)).normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'documento';
        cb(null, `${Date.now().toString(36)}-${base}.pdf`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024, files: 10 },
    fileFilter: (req, file, cb) => cb(null, /\.pdf$/i.test(file.originalname)),
  });
  app.post('/api/upload', subida.array('pdf', 10), h(async (req, res) => {
    if (!req.files?.length) return res.status(400).json({ error: 'Adjunta al menos un archivo .pdf (máx. 25 MB).' });
    const resultados = [];
    for (const f of req.files) {
      const cab = Buffer.alloc(5);
      const fd = fs.openSync(f.path, 'r');
      fs.readSync(fd, cab, 0, 5, 0);
      fs.closeSync(fd);
      if (cab.toString('latin1') !== '%PDF-') {
        fs.rmSync(f.path, { force: true });
        resultados.push({ archivo: f.originalname, ok: false, error: 'No es un PDF válido.' });
        continue;
      }
      const r = await puente.llamar('registrar_documento', { ruta_pdf: f.filename });
      if (r.isError) {
        fs.rmSync(f.path, { force: true });
        resultados.push({ archivo: f.originalname, ok: false, error: r.texto.replace(/^Error:\s*/, '') });
      } else resultados.push({ archivo: f.originalname, ok: true, ...r.json });
    }
    res.json({ resultados });
  }));

  // ------------------------------------------------------------ asistente (modelo + MCP)
  app.post('/api/chat', async (req, res) => {
    const { sesion: sid = 'default', mensaje, proveedor = 'simulado', apiKey, modelo } = req.body || {};
    if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.length > 4000) return res.status(400).json({ error: 'Mensaje vacío o demasiado largo (máx. 4000).' });
    res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emitir = (e) => res.write(JSON.stringify(e) + '\n');
    const ctrl = new AbortController();
    res.on('close', () => ctrl.abort());
    try {
      const prov = crearProveedor(proveedor, { apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : undefined, model: typeof modelo === 'string' && modelo.trim() ? modelo.trim() : undefined });
      emitir({ type: 'inicio', proveedor: prov.nombre, modelo: prov.model });
      await ejecutarTurno({ sesion: sesiones.obtener(String(sid).slice(0, 64)), sesiones, proveedor: prov, puente, texto: mensaje.trim(), emitir, senal: ctrl.signal });
    } catch (e) {
      console.error('[chat]', e.message);
      emitir({ type: 'error', error: limpiarError(e) });
    } finally {
      res.end();
    }
  });
  app.post('/api/chat/reset', (req, res) => (sesiones.reiniciar(String(req.body?.sesion || 'default')), res.json({ ok: true })));
  app.post('/api/chat/confirmar', h(async (req, res) => {
    const { pid, aceptar } = req.body || {};
    const p = sesiones.pendientes.get(pid);
    if (!p) return res.status(404).json({ error: 'La confirmación ya no existe o expiró.' });
    sesiones.pendientes.delete(pid);
    if (!aceptar) return res.json({ ejecutado: false });
    const r = await puente.llamar(p.name, p.args, 'confirmado-por-usuario');
    res.status(r.isError ? 422 : 200).json({ ejecutado: !r.isError, resultado: r.json ?? r.texto });
  }));

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) return res.status(400).json({ error: `Subida rechazada: ${err.message}` });
    res.status(err.status || 500).json({ error: err.message });
  });
  return { app, puente };
}

export function limpiarError(e) {
  const m = String(e.message || e);
  // Ojo con el orden y con las palabras sueltas: «generateContent» contiene «rate»,
  // y un 404 se confundía con un límite de uso.
  if (/\b401\b|\b403\b|api[_ -]?key|permission denied|unauthor/i.test(m)) return `El proveedor rechazó la clave o el acceso: ${m.slice(0, 200)}`;
  if (/\b404\b|not_?found|is not supported for/i.test(m)) return `Modelo no disponible: ${m.slice(0, 200)}. Escribe otro nombre de modelo en el campo «Modelo».`;
  if (/\b503\b|unavailable|high demand|overloaded/i.test(m)) return `El modelo está saturado ahora mismo (503). Ya se reintentó solo sin suerte: espera unos segundos y vuelve a enviar la pregunta, o escribe otro modelo en el campo «Modelo».`;
  if (/\b429\b|quota|rate limit|rate_limit|resource_exhausted|too many requests/i.test(m)) return `Límite de uso del proveedor alcanzado (429). Espera un momento o cambia de proveedor. ${m.slice(0, 160)}`;
  return m.slice(0, 400);
}

// ------------------------------------------------------------ arranque
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { app, puente } = await crearApp();
  const puerto = Number(process.env.PORT || 3000);
  const srv = app.listen(puerto, '127.0.0.1', () => console.log(`\n  Gestor de tesis → http://localhost:${puerto}\n`));
  const salir = async () => (await puente.cerrar(), srv.close(), process.exit(0));
  process.on('SIGINT', salir);
  process.on('SIGTERM', salir);
}
