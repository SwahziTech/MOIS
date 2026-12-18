// The ONLY file that knows which AI company MOIS uses.
// 2026-12-18: xAI Grok 4.3 first; the same day the user switched to OpenAI gpt-6-luna (card declined at xAI; cheapest).
// Changing provider later = rewrite this file; jobs and the app don't change.
//
// OpenAI Responses API: POST https://api.openai.com/v1/responses, Authorization: Bearer OPENAI_API_KEY.
// gpt-6-luna: text + image input, function calling, structured outputs, reasoning.effort none..max (default medium).
// Structured output: text.format = { type: 'json_schema', name, schema, strict }.
// Function calling: tools [{ type: 'function', name, description, parameters }]; calls come back as
// output items { type: 'function_call', call_id, name, arguments }; answers go back as
// { type: 'function_call_output', call_id, output } with previous_response_id.

const API = 'https://api.openai.com/v1/responses';
const KEY_NAME = 'OPENAI_API_KEY';
export const MODEL = 'gpt-6-luna';
// USD per 1M tokens (developers.openai.com pricing, 2026-12-18) — for the usage log only
const PRICE_IN = 0.10;
const PRICE_OUT = 0.50;

/** Is the AI set up on the server (key saved)? */
export const isReady = () => !!Deno.env.get(KEY_NAME);

export type Part =
  | { type: 'text'; text: string }
  | { type: 'image'; dataUrl: string };          // data:image/jpeg;base64,...

export type Tool = { name: string; description: string; parameters: Record<string, unknown> };

export type Usage = { input: number; output: number; costUsd: number };

export class ProviderError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function key() {
  const k = Deno.env.get(KEY_NAME);
  if (!k) throw new ProviderError(503, 'The AI is not set up yet (no key on the server).');
  return k;
}

function toInput(parts: Part[]) {
  return parts.map(p => (p.type === 'text'
    ? { type: 'input_text', text: p.text }
    : { type: 'input_image', image_url: p.dataUrl, detail: 'high' }));
}

// deno-lint-ignore no-explicit-any
async function post(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text)?.error?.message ?? JSON.parse(text)?.error ?? msg; } catch { /* plain text */ }
    throw new ProviderError(res.status === 401 ? 503 : 502, `AI service: ${msg}`);
  }
  return JSON.parse(text);
}

// deno-lint-ignore no-explicit-any
function outputText(r: any): string {
  if (typeof r.output_text === 'string') return r.output_text;
  for (const item of r.output ?? []) {
    if (item.type !== 'message') continue;
    for (const c of item.content ?? []) if (c.type === 'output_text' && typeof c.text === 'string') return c.text;
  }
  return '';
}

// deno-lint-ignore no-explicit-any
function usageOf(r: any, u: Usage) {
  const i = Number(r.usage?.input_tokens ?? r.usage?.prompt_tokens ?? 0);
  const o = Number(r.usage?.output_tokens ?? r.usage?.completion_tokens ?? 0);
  u.input += i; u.output += o;
  u.costUsd = (u.input * PRICE_IN + u.output * PRICE_OUT) / 1e6;
}

/** One request whose answer must match `schema` (a JSON Schema object). */
export async function askForJson<T>(o: {
  system: string; parts: Part[]; schemaName: string; schema: Record<string, unknown>;
  effort?: 'none' | 'low' | 'medium' | 'high';
}): Promise<{ data: T; usage: Usage }> {
  const usage: Usage = { input: 0, output: 0, costUsd: 0 };
  const r = await post({
    model: MODEL,
    reasoning: { effort: o.effort ?? 'low' },
    input: [
      { role: 'system', content: o.system },
      { role: 'user', content: toInput(o.parts) },
    ],
    text: { format: { type: 'json_schema', name: o.schemaName, schema: o.schema, strict: true } },
    store: false,
  });
  usageOf(r, usage);
  const t = outputText(r);
  try { return { data: JSON.parse(t) as T, usage }; }
  catch { throw new ProviderError(502, 'The AI answer could not be read. Try again.'); }
}

/**
 * A question answered with tools: the model may call `tools` (run by `run`) several times, then writes
 * its answer as plain text. `maxRounds` stops a runaway loop.
 */
export async function askWithTools(o: {
  system: string; question: string; tools: Tool[];
  run: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  effort?: 'low' | 'medium' | 'high'; maxRounds?: number;
}): Promise<{ text: string; usage: Usage; toolCalls: number }> {
  const usage: Usage = { input: 0, output: 0, costUsd: 0 };
  const tools = o.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
  let r = await post({
    model: MODEL, reasoning: { effort: o.effort ?? 'medium' }, tools,
    input: [{ role: 'system', content: o.system }, { role: 'user', content: o.question }],
  });
  usageOf(r, usage);
  let calls = 0;
  for (let round = 0; round < (o.maxRounds ?? 8); round++) {
    // deno-lint-ignore no-explicit-any
    const fc = (r.output ?? []).filter((x: any) => x.type === 'function_call');
    if (!fc.length) break;
    const outputs = [];
    for (const c of fc) {
      calls++;
      let result: unknown;
      try { result = await o.run(c.name, JSON.parse(c.arguments || '{}')); }
      catch (e) { result = { error: e instanceof Error ? e.message : String(e) }; }
      outputs.push({ type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(result).slice(0, 60000) });
    }
    r = await post({ model: MODEL, reasoning: { effort: o.effort ?? 'medium' }, tools, previous_response_id: r.id, input: outputs });
    usageOf(r, usage);
  }
  return { text: outputText(r).trim(), usage, toolCalls: calls };
}
