// "Modelo" simulado: NO es una IA. Es un planificador por reglas que usa la misma interfaz que
// Claude/Gemini. Sirve para (1) probar de punta a punta el bucle agente ↔ MCP sin gastar API,
// y (2) tener un plan B para la demo si falla la red o la cuota. La interfaz lo rotula como simulado.

const STOP = new Set('de la el los las un una unos unas y o en para por con sobre del al que me mi mis quiero dame dime busca buscar encuentra encuentrame documentos documento articulos articulo papers paper hay algo acerca tema temas los las cita citas citame genera generar bibliografia ficha lectura hazme haz crea crear apa mla estilo'.split(' '));

function ultimoTextoUsuario(mensajes) {
  for (let i = mensajes.length - 1; i >= 0; i--) {
    const m = mensajes[i];
    if (m.role === 'user' && typeof m.content === 'string') return { texto: m.content, indice: i };
  }
  return { texto: '', indice: -1 };
}

/** Pasos ya ejecutados en este turno: [{name, input, resultado(json|string), error}] */
function pasosHechos(mensajes, desde) {
  const pasos = [];
  const porId = new Map();
  for (const m of mensajes.slice(desde + 1)) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === 'tool_use') {
        const p = { name: b.name, input: b.input };
        porId.set(b.id, p);
        pasos.push(p);
      } else if (b.type === 'tool_result') {
        const p = porId.get(b.tool_use_id);
        if (p) {
          p.error = Boolean(b.is_error);
          try {
            p.json = JSON.parse(b.content);
          } catch {
            p.json = null;
          }
          p.texto = b.content;
        }
      }
    }
  }
  return pasos;
}

const palabrasClave = (t) =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .match(/[a-z0-9]{3,}/g)
    ?.filter((w) => !STOP.has(w))
    .slice(0, 5)
    .join(' ') || '';

let contador = 0;
const llamada = (name, input) => ({ type: 'tool_use', id: `sim_${++contador}`, name, input });

export function crearSimulado() {
  return {
    nombre: 'simulado',
    model: 'reglas-sin-ia',
    async turno({ mensajes }) {
      const { texto, indice } = ultimoTextoUsuario(mensajes);
      const t = texto.toLowerCase();
      const pasos = pasosHechos(mensajes, indice);
      const id = Number((t.match(/\b(?:id|n[uú]mero|#|documento)\s*(\d+)/) || t.match(/\b(\d{1,4})\b/) || [])[1]) || null;
      const estilo = /\bmla\b/.test(t) ? 'mla' : 'apa';
      const dice = (...ps) => ps.some((p) => t.includes(p));
      const plan = (blocks) => ({ content: blocks });
      const cierre = (s) => ({ content: [{ type: 'text', text: s }] });
      const ultimo = pasos[pasos.length - 1];

      // ---- sin pasos todavía: decidir primera herramienta
      if (!pasos.length) {
        if (dice('borra', 'elimina', 'eliminar', 'quita') && id) return plan([llamada('eliminar_referencia', { id, confirmar: true })]);
        if (dice('estad', 'cuántos', 'cuantos', 'resumen de la biblioteca', 'panorama')) return plan([llamada('resumen_biblioteca', {})]);
        if (dice('organiza', 'agrupa', 'ordena', 'por autor', 'por año', 'por anio', 'por tema', 'por fuente', 'lista')) {
          const por = dice('autor') ? 'autor' : dice('año', 'anio') ? 'anio' : dice('fuente') ? 'fuente' : dice('tema') ? 'tema' : 'titulo';
          return plan([llamada('listar_documentos', { organizar_por: por })]);
        }
        if (dice('bibliograf')) {
          const kw = palabrasClave(t);
          return kw && dice('sobre', 'tema') ? plan([llamada('buscar_documentos', { consulta: kw })]) : plan([llamada('generar_bibliografia', { estilo })]);
        }
        if (dice('cita', 'cítame', 'citar', 'referencia')) {
          return id ? plan([llamada('generar_cita', { id, estilo })]) : plan([llamada('buscar_documentos', { consulta: palabrasClave(t) || t.slice(0, 60), limite: 3 })]);
        }
        if (dice('ficha', 'resum')) {
          return id ? plan([llamada('obtener_documento', { id })]) : plan([llamada('buscar_documentos', { consulta: palabrasClave(t) || t.slice(0, 60), limite: 3 })]);
        }
        return plan([llamada('buscar_documentos', { consulta: palabrasClave(t) || t.slice(0, 60), limite: 6 })]);
      }

      // ---- encadenar según lo último que se ejecutó
      if (ultimo.error) return cierre(`No pude completar la acción: ${ultimo.texto}`);
      const j = ultimo.json;

      if (ultimo.name === 'buscar_documentos') {
        const primero = j?.resultados?.[0];
        if (!primero) return cierre(`No encontré documentos para «${j?.consulta}» en la biblioteca.`);
        if (dice('bibliograf')) return plan([llamada('generar_bibliografia', { ids: j.resultados.map((r) => r.id), estilo })]);
        if (dice('cita', 'citar', 'referencia')) return plan([llamada('generar_cita', { id: primero.id, estilo })]);
        if (dice('ficha')) return plan([llamada('obtener_documento', { id: primero.id })]);
        const lineas = j.resultados.map((r, i) => {
          const frag = r.fragmentos?.[0] ? ` — p. ${r.fragmentos[0].pagina}: «${r.fragmentos[0].texto.replace(/\s+/g, ' ').slice(0, 160)}»` : '';
          return `${i + 1}. **${r.titulo}** (${r.autores.join('; ') || 'sin autor'}, ${r.anio ?? 's. f.'}) · id ${r.id}${frag}`;
        });
        return cierre(`Encontré ${j.total} documento(s) para «${j.consulta}»:\n\n${lineas.join('\n')}`);
      }
      if (ultimo.name === 'obtener_documento' && dice('ficha', 'resum')) {
        const hechos = pasos.filter((p) => p.name === 'buscar_en_documento');
        const idDoc = j.id;
        if (hechos.length < 3) {
          const consultas = ['problema objetivo', 'método', 'resultados', 'limitaciones'];
          return plan([llamada('buscar_en_documento', { id: idDoc, consulta: consultas[hechos.length], limite: 2 })]);
        }
      }
      if (ultimo.name === 'buscar_en_documento') {
        const hechos = pasos.filter((p) => p.name === 'buscar_en_documento');
        const doc = pasos.find((p) => p.name === 'obtener_documento')?.json;
        if (hechos.length < 3) {
          const consultas = ['problema objetivo', 'método', 'resultados', 'limitaciones'];
          return plan([llamada('buscar_en_documento', { id: doc.id, consulta: consultas[hechos.length], limite: 2 })]);
        }
        const p = (i) => hechos[i]?.json?.pasajes?.[0];
        const lim = (x) => x?.texto?.replace(/\s+/g, ' ').slice(0, 400);
        return plan([
          llamada('guardar_ficha_lectura', {
            id: doc.id,
            resumen: (doc.resumen || 'Sin resumen registrado.').slice(0, 900),
            problema: lim(p(0)),
            metodo: lim(p(1)),
            hallazgos: lim(p(2)),
            relevancia: 'Ficha generada en modo simulado a partir de los pasajes recuperados; revísala y complétala.',
          }),
        ]);
      }
      if (ultimo.name === 'guardar_ficha_lectura') return cierre(`Guardé la ficha de lectura del documento ${ultimo.input.id} (modo simulado: son pasajes del texto, no una redacción de IA). Ábrela en la biblioteca, pestaña «Ficha de lectura» del documento.`);
      if (ultimo.name === 'generar_cita') return cierre(`**${j.estilo}**\n\n${j.referencia}\n\nEn el texto: ${j.en_texto.parentetica}${j.advertencias?.length ? '\n\n⚠ ' + j.advertencias.join(' ') : ''}`);
      if (ultimo.name === 'generar_bibliografia') return cierre(`Bibliografía (${j.estilo}, ${j.total} referencias):\n\n${j.referencias.map((r) => '- ' + r.referencia).join('\n')}`);
      if (ultimo.name === 'listar_documentos')
        return cierre(`Biblioteca organizada por **${j.organizado_por}** (${j.total_documentos} documentos):\n\n${j.grupos.map((g) => `- **${g.clave}** (${g.cantidad}): ${g.documentos.map((d) => d.titulo).join('; ')}`).join('\n')}`);
      if (ultimo.name === 'resumen_biblioteca')
        return cierre(`La biblioteca tiene ${j.total} documentos: ${j.con_pdf} con PDF y ${j.con_ficha} con ficha de lectura. Temas principales: ${j.temas.slice(0, 5).map((x) => `${x.tema} (${x.n})`).join(', ') || 'ninguno'}.`);
      if (ultimo.name === 'eliminar_referencia') return cierre(j?.eliminado ? `Eliminé «${j.titulo}».` : 'Para eliminarlo necesito tu confirmación: pulsa «Confirmar» en la tarjeta que aparece en el chat.');
      return cierre('Listo.');
    },
  };
}
