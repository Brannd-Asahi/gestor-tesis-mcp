// Capa de datos: SQLite + FTS5 (búsqueda de texto completo, insensible a tildes).
// Es la "fuente de datos" (capa 5 de la arquitectura). Solo el servidor MCP la usa.
import { DatabaseSync } from 'node:sqlite'; // SQLite integrado en Node (>= 22.13): sin módulos nativos que compilar
import fs from 'node:fs';
import path from 'node:path';

export function abrirDB(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'gestor.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS documentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      titulo TEXT NOT NULL,
      autores TEXT NOT NULL DEFAULT '[]',
      anio INTEGER,
      tipo TEXT NOT NULL DEFAULT 'articulo',
      fuente TEXT,
      volumen TEXT, numero TEXT, paginas TEXT, edicion TEXT, nivel TEXT,
      doi TEXT UNIQUE,
      url TEXT,
      resumen TEXT,
      idioma TEXT,
      archivo TEXT,
      n_paginas INTEGER,
      estado TEXT NOT NULL DEFAULT 'por_leer',
      notas TEXT,
      creado_en TEXT NOT NULL DEFAULT (datetime('now')),
      actualizado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS temas (
      doc_id INTEGER NOT NULL REFERENCES documentos(id) ON DELETE CASCADE,
      tema TEXT NOT NULL,
      PRIMARY KEY (doc_id, tema)
    );
    CREATE TABLE IF NOT EXISTS fichas (
      doc_id INTEGER PRIMARY KEY REFERENCES documentos(id) ON DELETE CASCADE,
      problema TEXT, metodo TEXT, hallazgos TEXT, limitaciones TEXT,
      relevancia TEXT, resumen TEXT, citas_textuales TEXT NOT NULL DEFAULT '[]',
      creado_en TEXT NOT NULL DEFAULT (datetime('now')),
      actualizado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
      titulo, autores, resumen, temas,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
      texto, doc_id UNINDEXED, pagina UNINDEXED,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE INDEX IF NOT EXISTS idx_docs_anio ON documentos(anio);
  `);
  db.exec(`CREATE TABLE IF NOT EXISTS archivos_con_error (
    archivo TEXT PRIMARY KEY, mtime INTEGER NOT NULL, error TEXT NOT NULL, creado_en TEXT NOT NULL DEFAULT (datetime('now'))
  );`);
  // Migración: bases creadas antes de agregar carpetas (capítulos).
  if (!db.prepare('PRAGMA table_info(documentos)').all().some((c) => c.name === 'carpeta')) {
    db.exec('ALTER TABLE documentos ADD COLUMN carpeta TEXT');
  }
  if (!db.prepare('PRAGMA table_info(fichas)').all().some((c) => c.name === 'automatica')) {
    db.exec('ALTER TABLE fichas ADD COLUMN automatica INTEGER NOT NULL DEFAULT 0');
  }
  return new Biblioteca(db);
}

const JSON_PARSE = (s, def) => {
  try {
    return JSON.parse(s);
  } catch {
    return def;
  }
};

/** Convierte una frase del usuario en una consulta FTS5 segura (sin sintaxis peligrosa). */
export function consultaFTS(texto, modo = 'AND') {
  const tokens = (texto || '')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu);
  if (!tokens?.length) return null;
  const unicos = [...new Set(tokens)].slice(0, 12);
  return unicos.map((t) => `"${t}"*`).join(modo === 'OR' ? ' OR ' : ' AND ');
}

export class Biblioteca {
  cerrar() {
    try { this.db.close(); } catch { /* ya estaba cerrada */ }
  }

  constructor(db) {
    this.db = db;
    // node:sqlite no trae transacciones helper: este envoltorio hace BEGIN/COMMIT/ROLLBACK.
    this.db.transaction = (fn) => () => {
      db.exec('BEGIN');
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    };
    this.q = {
      insDoc: db.prepare(`INSERT INTO documentos
        (titulo, autores, anio, tipo, fuente, volumen, numero, paginas, edicion, nivel, doi, url, resumen, idioma, archivo, n_paginas, estado, notas, carpeta)
        VALUES (@titulo, @autores, @anio, @tipo, @fuente, @volumen, @numero, @paginas, @edicion, @nivel, @doi, @url, @resumen, @idioma, @archivo, @n_paginas, @estado, @notas, @carpeta)`),
      getDoc: db.prepare('SELECT * FROM documentos WHERE id = ?'),
      getTemas: db.prepare('SELECT tema FROM temas WHERE doc_id = ? ORDER BY tema'),
      delDocFts: db.prepare('DELETE FROM docs_fts WHERE rowid = ?'),
      insDocFts: db.prepare('INSERT INTO docs_fts(rowid, titulo, autores, resumen, temas) VALUES (?, ?, ?, ?, ?)'),
      delPagFts: db.prepare('DELETE FROM pages_fts WHERE doc_id = ?'),
      insPagFts: db.prepare('INSERT INTO pages_fts(texto, doc_id, pagina) VALUES (?, ?, ?)'),
      getPagina: db.prepare('SELECT texto FROM pages_fts WHERE doc_id = ? AND pagina = ?'),
      getPaginas: db.prepare('SELECT pagina, texto FROM pages_fts WHERE doc_id = ? ORDER BY CAST(pagina AS INTEGER)'),
      porDoi: db.prepare('SELECT id FROM documentos WHERE doi = ? COLLATE NOCASE'),
      porArchivo: db.prepare('SELECT id FROM documentos WHERE archivo = ?'),
      delDoc: db.prepare('DELETE FROM documentos WHERE id = ?'),
      getFicha: db.prepare('SELECT * FROM fichas WHERE doc_id = ?'),
    };
  }

  _doc(row) {
    if (!row) return null;
    const { autores, ...resto } = row;
    return { ...resto, autores: JSON_PARSE(autores, []), temas: this.q.getTemas.all(row.id).map((r) => r.tema) };
  }

  _reindexar(id) {
    const d = this._doc(this.q.getDoc.get(id));
    this.q.delDocFts.run(id);
    if (!d) return;
    this.q.insDocFts.run(
      id,
      d.titulo,
      d.autores.map((a) => `${a.nombre || ''} ${a.apellido}`).join(' '),
      d.resumen || '',
      d.temas.join(' ')
    );
  }

  obtener(id) {
    return this._doc(this.q.getDoc.get(id));
  }

  existeDoi(doi) {
    return doi ? this.q.porDoi.get(doi)?.id ?? null : null;
  }

  /** Memoria de archivos que fallaron al procesarse (para no reintentarlos ni avisar en bucle). */
  errorArchivo(archivo) {
    return this.db.prepare('SELECT mtime, error FROM archivos_con_error WHERE archivo = ?').get(archivo) ?? null;
  }

  marcarErrorArchivo(archivo, mtime, error) {
    this.db.prepare('INSERT INTO archivos_con_error(archivo, mtime, error) VALUES (?, ?, ?) ON CONFLICT(archivo) DO UPDATE SET mtime = excluded.mtime, error = excluded.error').run(archivo, Math.floor(mtime), String(error).slice(0, 500));
  }

  limpiarErrorArchivo(archivo) {
    this.db.prepare('DELETE FROM archivos_con_error WHERE archivo = ?').run(archivo);
  }

  existeArchivo(archivo) {
    return this.q.porArchivo.get(archivo)?.id ?? null;
  }

  crear(d, paginasTexto = []) {
    const tx = this.db.transaction(() => {
      const info = this.q.insDoc.run({
        titulo: d.titulo,
        autores: JSON.stringify(d.autores ?? []),
        anio: d.anio ?? null,
        tipo: d.tipo ?? 'articulo',
        fuente: d.fuente ?? null,
        volumen: d.volumen ?? null,
        numero: d.numero ?? null,
        paginas: d.paginas ?? null,
        edicion: d.edicion ?? null,
        nivel: d.nivel ?? null,
        doi: d.doi ?? null,
        url: d.url ?? null,
        resumen: d.resumen ?? null,
        idioma: d.idioma ?? null,
        archivo: d.archivo ?? null,
        n_paginas: paginasTexto.length || d.n_paginas || null,
        estado: d.estado ?? 'por_leer',
        notas: d.notas ?? null,
        carpeta: d.carpeta ?? null,
      });
      const id = Number(info.lastInsertRowid);
      this._setTemas(id, d.temas ?? []);
      paginasTexto.forEach((txt, i) => this.q.insPagFts.run(txt, id, String(i + 1)));
      this._reindexar(id);
      return id;
    });
    return this.obtener(tx());
  }

  _setTemas(id, temas) {
    const ins = this.db.prepare('INSERT OR IGNORE INTO temas(doc_id, tema) VALUES (?, ?)');
    this.db.prepare('DELETE FROM temas WHERE doc_id = ?').run(id);
    for (const t of new Set(temas.map((x) => x.trim().toLowerCase()).filter(Boolean))) ins.run(id, t);
  }

  actualizar(id, cambios) {
    const actual = this.obtener(id);
    if (!actual) return null;
    const permitidos = ['titulo', 'anio', 'tipo', 'fuente', 'volumen', 'numero', 'paginas', 'edicion', 'nivel', 'doi', 'url', 'resumen', 'idioma', 'estado', 'notas', 'carpeta'];
    const sets = [];
    const params = { id };
    for (const k of permitidos) {
      if (k in cambios) {
        sets.push(`${k} = @${k}`);
        params[k] = cambios[k] === '' ? null : cambios[k];
      }
    }
    if ('autores' in cambios) {
      sets.push('autores = @autores');
      params.autores = JSON.stringify(cambios.autores);
    }
    const tx = this.db.transaction(() => {
      if (sets.length) {
        this.db.prepare(`UPDATE documentos SET ${sets.join(', ')}, actualizado_en = datetime('now') WHERE id = @id`).run(params);
      }
      if ('temas' in cambios) this._setTemas(id, cambios.temas);
      this._reindexar(id);
    });
    tx();
    return this.obtener(id);
  }

  agregarTemas(id, temas) {
    const d = this.obtener(id);
    if (!d) return null;
    return this.actualizar(id, { temas: [...d.temas, ...temas] });
  }

  eliminar(id) {
    const tx = this.db.transaction(() => {
      this.q.delPagFts.run(id);
      this.q.delDocFts.run(id);
      return this.q.delDoc.run(id).changes;
    });
    return tx() > 0;
  }

  paginaTexto(id, pagina) {
    return this.q.getPagina.get(id, String(pagina))?.texto ?? null;
  }

  paginasTexto(id) {
    return this.q.getPaginas.all(id);
  }

  /** Lista con filtros. Devuelve documentos completos (sin texto). */
  listar({ tema, autor, anioDesde, anioHasta, tipo, estado, fuente, carpeta, orden = 'titulo' } = {}) {
    const where = [];
    const p = {};
    if (tema) {
      where.push('EXISTS (SELECT 1 FROM temas t WHERE t.doc_id = d.id AND t.tema = @tema)');
      p.tema = tema.trim().toLowerCase();
    }
    if (autor) {
      where.push('LOWER(d.autores) LIKE @autor');
      p.autor = `%${autor.toLowerCase().replace(/[%_]/g, '')}%`;
    }
    if (anioDesde) (where.push('d.anio >= @desde'), (p.desde = anioDesde));
    if (anioHasta) (where.push('d.anio <= @hasta'), (p.hasta = anioHasta));
    if (tipo) (where.push('d.tipo = @tipo'), (p.tipo = tipo));
    if (estado) (where.push('d.estado = @estado'), (p.estado = estado));
    if (carpeta) (where.push('LOWER(d.carpeta) = @carpeta'), (p.carpeta = carpeta.trim().toLowerCase()));
    if (fuente) (where.push('LOWER(d.fuente) LIKE @fuente'), (p.fuente = `%${fuente.toLowerCase().replace(/[%_]/g, '')}%`));
    const sql = `SELECT d.* FROM documentos d ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const docs = this.db.prepare(sql).all(p).map((r) => this._doc(r));
    const ap = (d) => (d.autores[0]?.apellido || '').toLowerCase();
    const cmp = {
      titulo: (a, b) => a.titulo.localeCompare(b.titulo, 'es'),
      autor: (a, b) => ap(a).localeCompare(ap(b), 'es') || a.titulo.localeCompare(b.titulo, 'es'),
      anio: (a, b) => (b.anio || 0) - (a.anio || 0),
      reciente: (a, b) => b.id - a.id,
    }[orden];
    return docs.sort(cmp || cmp_default);
  }

  /** Búsqueda: metadatos + texto completo por página. Devuelve fragmentos con página. */
  buscar(consulta, { tema, autor, anioDesde, anioHasta, carpeta, limite = 10 } = {}) {
    const permitidos = new Set(this.listar({ tema, autor, anioDesde, anioHasta, carpeta }).map((d) => d.id));
    if (!permitidos.size) return [];
    const resultados = new Map();
    for (const modo of ['AND', 'OR']) {
      const fts = consultaFTS(consulta, modo);
      if (!fts) return [];
      const metas = this.db
        .prepare('SELECT rowid AS id, bm25(docs_fts, 6, 3, 2, 4) AS r FROM docs_fts WHERE docs_fts MATCH ? ORDER BY r LIMIT 100')
        .all(fts);
      const paginas = this.db
        .prepare(
          `SELECT doc_id, pagina, bm25(pages_fts) AS r,
                  snippet(pages_fts, 0, '«', '»', ' … ', 28) AS frag
             FROM pages_fts WHERE pages_fts MATCH ? ORDER BY r LIMIT 200`
        )
        .all(fts);
      for (const m of metas) {
        if (!permitidos.has(m.id)) continue;
        const e = resultados.get(m.id) ?? { id: m.id, puntaje: 0, fragmentos: [], enMetadatos: false };
        e.puntaje += -m.r * 2; // bm25 es negativo: más negativo = más relevante
        e.enMetadatos = true;
        resultados.set(m.id, e);
      }
      for (const p of paginas) {
        const id = Number(p.doc_id);
        if (!permitidos.has(id)) continue;
        const e = resultados.get(id) ?? { id, puntaje: 0, fragmentos: [], enMetadatos: false };
        if (e.fragmentos.length < 3) e.fragmentos.push({ pagina: Number(p.pagina), texto: p.frag });
        e.puntaje += -p.r;
        resultados.set(id, e);
      }
      if (resultados.size) break; // si AND encontró algo no hace falta relajar
    }
    return [...resultados.values()]
      .sort((a, b) => b.puntaje - a.puntaje)
      .slice(0, limite)
      .map((r) => ({ ...r, documento: this.obtener(r.id) }));
  }

  /** Fragmentos relevantes de UN documento (para que el modelo cite con página). */
  fragmentos(id, consulta, limite = 4) {
    for (const modo of ['AND', 'OR']) {
      const fts = consultaFTS(consulta, modo);
      if (!fts) return [];
      const filas = this.db
        .prepare(
          `SELECT pagina, snippet(pages_fts, 0, '', '', ' … ', 60) AS frag, bm25(pages_fts) AS r
             FROM pages_fts WHERE pages_fts MATCH ? AND doc_id = ? ORDER BY r LIMIT ?`
        )
        .all(fts, id, limite);
      if (filas.length) return filas.map((f) => ({ pagina: Number(f.pagina), texto: f.frag }));
    }
    return [];
  }

  guardarFicha(id, f) {
    const existe = this.q.getFicha.get(id);
    const valores = {
      id,
      problema: f.problema ?? null,
      metodo: f.metodo ?? null,
      hallazgos: f.hallazgos ?? null,
      limitaciones: f.limitaciones ?? null,
      relevancia: f.relevancia ?? null,
      resumen: f.resumen ?? null,
      citas: JSON.stringify(f.citas_textuales ?? []),
      automatica: f.automatica ? 1 : 0,
    };
    if (existe) {
      this.db
        .prepare(`UPDATE fichas SET problema=@problema, metodo=@metodo, hallazgos=@hallazgos, limitaciones=@limitaciones,
                  relevancia=@relevancia, resumen=@resumen, citas_textuales=@citas, automatica=@automatica, actualizado_en=datetime('now') WHERE doc_id=@id`)
        .run(valores);
    } else {
      this.db
        .prepare(`INSERT INTO fichas(doc_id, problema, metodo, hallazgos, limitaciones, relevancia, resumen, citas_textuales, automatica)
                  VALUES (@id, @problema, @metodo, @hallazgos, @limitaciones, @relevancia, @resumen, @citas, @automatica)`)
        .run(valores);
    }
    return this.ficha(id);
  }

  ficha(id) {
    const r = this.q.getFicha.get(id);
    if (!r) return null;
    const { citas_textuales, ...resto } = r;
    return { ...resto, citas_textuales: JSON_PARSE(citas_textuales, []) };
  }

  temas() {
    return this.db.prepare('SELECT tema, COUNT(*) AS n FROM temas GROUP BY tema ORDER BY n DESC, tema').all();
  }

  estadisticas() {
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM documentos').get().n;
    const porAnio = this.db.prepare('SELECT anio, COUNT(*) AS n FROM documentos WHERE anio IS NOT NULL GROUP BY anio ORDER BY anio').all();
    const porTipo = this.db.prepare('SELECT tipo, COUNT(*) AS n FROM documentos GROUP BY tipo ORDER BY n DESC').all();
    const porEstado = this.db.prepare('SELECT estado, COUNT(*) AS n FROM documentos GROUP BY estado').all();
    const porFuente = this.db
      .prepare("SELECT COALESCE(NULLIF(fuente,''),'(sin fuente)') AS fuente, COUNT(*) AS n FROM documentos GROUP BY 1 ORDER BY n DESC, fuente LIMIT 10")
      .all();
    const porCarpeta = this.db
      .prepare("SELECT COALESCE(NULLIF(carpeta,''),'(sin carpeta)') AS carpeta, COUNT(*) AS n FROM documentos GROUP BY 1 ORDER BY carpeta")
      .all();
    const conFicha = this.db.prepare('SELECT COUNT(*) AS n FROM fichas').get().n;
    const conPdf = this.db.prepare('SELECT COUNT(*) AS n FROM documentos WHERE archivo IS NOT NULL').get().n;
    const sinDoi = this.db.prepare("SELECT COUNT(*) AS n FROM documentos WHERE doi IS NULL AND (tipo='articulo')").get().n;
    return { total, con_ficha: conFicha, con_pdf: conPdf, articulos_sin_doi: sinDoi, por_anio: porAnio, por_tipo: porTipo, por_estado: porEstado, por_fuente: porFuente, por_carpeta: porCarpeta, temas: this.temas() };
  }
}

function cmp_default(a, b) {
  return a.titulo.localeCompare(b.titulo, 'es');
}
