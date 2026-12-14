import { GoogleGenAI } from '@google/genai';

// Traduce el historial interno a "contents" de Gemini.
// Los modelos con razonamiento exigen devolver tal cual las partes (thoughtSignature) de la
// llamada a función anterior, por eso el mensaje del asistente guarda `_raw`.
function aContents(mensajes) {
  const nombrePorId = new Map();
  const out = [];
  for (const m of mensajes) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
      continue;
    }
    if (m.role === 'assistant') {
      for (const b of m.content) if (b.type === 'tool_use') nombrePorId.set(b.id, b.name);
      if (m._raw) out.push({ role: 'model', parts: m._raw });
      else
        out.push({
          role: 'model',
          parts: m.content.map((b) => (b.type === 'text' ? { text: b.text } : { functionCall: { name: b.name, args: b.input } })),
        });
    } else {
      out.push({
        role: 'user',
        parts: m.content.map((b) =>
          b.type === 'tool_result'
            ? { functionResponse: { name: nombrePorId.get(b.tool_use_id) || 'herramienta', response: b.is_error ? { error: b.content } : { resultado: b.content } } }
            : { text: b.text }
        ),
      });
    }
  }
  return out;
}

// Gemini devuelve 503 («high demand») o 429 cuando está saturado o se alcanza la cuota.
// Son fallos pasajeros: reintentamos un par de veces antes de molestar al usuario.
const RECUPERABLE = /\b(429|503)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|try again/i;
const ESPERAS = [1500, 4000];

async function conReintentos(fn) {
  for (let intento = 0; ; intento++) {
    try {
      return await fn();
    } catch (e) {
      if (intento >= ESPERAS.length || !RECUPERABLE.test(String(e?.message || e))) throw e;
      await new Promise((r) => setTimeout(r, Number(process.env.GEMINI_ESPERA_MS ?? ESPERAS[intento])));
    }
  }
}

export function crearGemini({ apiKey, model }) {
  if (!apiKey) throw new Error('Falta la API key de Gemini (GEMINI_API_KEY o el campo de la interfaz).');
  // El SDK apunta por defecto a la versión «v1» de la API, donde no existen los modelos
  // con nombre «…-latest». Usamos v1beta, que es la que los publica.
  const ai = new GoogleGenAI({ apiKey, apiVersion: process.env.GEMINI_API_VERSION || 'v1beta' });
  return {
    nombre: 'gemini',
    model,
    async turno({ system, mensajes, tools }) {
      const resp = await conReintentos(() =>
        ai.models.generateContent({
          model,
          contents: aContents(mensajes),
          config: {
            systemInstruction: system,
            maxOutputTokens: 2048,
            tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.inputSchema })) }],
          },
        })
      );
      const parts = resp.candidates?.[0]?.content?.parts ?? [];
      const content = [];
      let n = 0;
      for (const p of parts) {
        if (p.text && !p.thought) content.push({ type: 'text', text: p.text });
        if (p.functionCall) content.push({ type: 'tool_use', id: p.functionCall.id || `g${Date.now()}_${n++}`, name: p.functionCall.name, input: p.functionCall.args ?? {} });
      }
      const bloqueado = resp.promptFeedback?.blockReason || (!content.length && resp.candidates?.[0]?.finishReason);
      if (!content.length && bloqueado) content.push({ type: 'text', text: `(El modelo no devolvió contenido: ${bloqueado})` });
      return { content, _raw: parts, detenido: resp.candidates?.[0]?.finishReason, uso: resp.usageMetadata };
    },
  };
}
