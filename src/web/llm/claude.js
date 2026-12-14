import Anthropic from '@anthropic-ai/sdk';

export function crearClaude({ apiKey, model }) {
  if (!apiKey) throw new Error('Falta la API key de Claude (ANTHROPIC_API_KEY o el campo de la interfaz).');
  const client = new Anthropic({ apiKey });
  return {
    nombre: 'claude',
    model,
    async turno({ system, mensajes, tools }) {
      const resp = await client.messages.create({
        model,
        max_tokens: 2048,
        system,
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
        messages: mensajes.map((m) => ({ role: m.role, content: m.content })),
      });
      const content = resp.content
        .filter((b) => b.type === 'text' || b.type === 'tool_use')
        .map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: 'tool_use', id: b.id, name: b.name, input: b.input }));
      return { content, detenido: resp.stop_reason, uso: resp.usage };
    },
  };
}
