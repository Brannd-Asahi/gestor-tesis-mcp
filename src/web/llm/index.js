// Proveedores de modelo. Cada uno traduce el formato interno (estilo Anthropic) a su API.
//   mensaje interno:  { role: 'user'|'assistant', content: string | [bloques] }
//   bloques:          {type:'text',text} | {type:'tool_use',id,name,input} | {type:'tool_result',tool_use_id,content,is_error}
import { crearClaude } from './claude.js';
import { crearGemini } from './gemini.js';
import { crearSimulado } from './simulado.js';

export function crearProveedor(nombre, { apiKey, model } = {}) {
  switch (nombre) {
    case 'claude':
      return crearClaude({ apiKey: apiKey || process.env.ANTHROPIC_API_KEY, model: model || process.env.CLAUDE_MODEL || 'claude-sonnet-5-5' });
    case 'gemini':
      return crearGemini({ apiKey: apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY, model: model || process.env.GEMINI_MODEL || 'gemini-flash-latest' });
    case 'simulado':
      return crearSimulado();
    default:
      throw new Error(`Proveedor desconocido: ${nombre}`);
  }
}

export function proveedoresDisponibles() {
  return {
    claude: Boolean(process.env.ANTHROPIC_API_KEY),
    gemini: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
    simulado: true,
  };
}
