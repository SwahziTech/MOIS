// The ONLY file that knows which AI company MOIS uses.
// 2026-12-18: xAI Grok 4.3 → OpenAI gpt-6-luna → Google Gemini free tier (the user: no paid card; "code such that real
// datas are coded" — names are swapped for codes in coding.ts before anything reaches this file).
// Changing provider later = rewrite this file; jobs and the app don't change.
//
// Gemini generateContent: POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent,
// header x-goog-api-key. Body: systemInstruction, contents [{ role: user|model, parts }], tools [{ functionDeclarations }],
// generationConfig { responseMimeType, responseJsonSchema, thinkingConfig { thinkingLevel } }.
// Function calls come back as parts { functionCall: { name, id, args } }; the model's parts are sent back UNCHANGED
// (they carry thoughtSignature), then a user turn of { functionResponse: { name, id, response } } parts.

const KEY_NAME = 'GEMINI_API_KEY';
export const MODEL = 'gemini-3.8-flash';
const API = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
// free tier: no charge (Google may use free-tier data to improve its products — hence the coding)
const PRICE_IN = 0;
const PRICE_OUT = 0;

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

type Effort = 'none' | 'low' | 'medium' | 'high';
// gemini-3.8-flash takes LOW / MEDIUM / HIGH
const level = (e?: Effort) => (e === 'high' ? 'HIGH' : e === 'medium' ? 'MEDIUM' : 'LOW');

function key() {
  const k = Deno.env.get(KEY_NAME);
  if (!k) throw new ProviderError(503, 'The AI is not set up yet (no key on the server).');
  return k;
}

function toParts(parts: Part[]) {
  return parts.map(p => {
    if (p.type === 'text') return { text: p.text };
    const m = /^data:([^;]+);base64,(.*)$/.exec(p.dataUrl);
    return { inlineData: { mimeType: m?.[1] ?? 'image/jpeg', data: m?.[2] ?? '' } };
  });
}

// deno-lint-ignore no-explicit-any
async function post(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'x-goog-api-key': key(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text)?.error?.message ?? msg; } catch { /* plain text */ }
    if (res.status === 429) throw new ProviderError(429, 'The free AI allowance is used up for now. Try again later.');
    throw new ProviderError(res.status === 401 || res.status === 403 ? 503 : 502, `AI service: ${msg}`);
  }
  return JSON.parse(text);
}

// deno-lint-ignore no-explicit-any
const partsOf = (r: any): any[] => r.candidates?.[0]?.content?.parts ?? [];
// deno-lint-ignore no-explicit-any
const textOf = (r: any) => partsOf(r).filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('');

// deno-lint-ignore no-explicit-any
function usageOf(r: any, u: Usage) {
  u.input += Number(r.usageMetadata?.promptTokenCount ?? 0);
  u.output += Number(r.usageMetadata?.candidatesTokenCount ?? 0) + Number(r.usageMetadata?.thoughtsTokenCount ?? 0);
  u.costUsd = (u.input * PRICE_IN + u.output * PRICE_OUT) / 1e6;
}

/** One request whose answer must match `schema` (a JSON Schema object). */
export async function askForJson<T>(o: {
  system: string; parts: Part[]; schemaName: string; schema: Record<string, unknown>; effort?: Effort;
}): Promise<{ data: T; usage: Usage }> {
  const usage: Usage = { input: 0, output: 0, costUsd: 0 };
  const r = await post({
    systemInstruction: { parts: [{ text: o.system }] },
    contents: [{ role: 'user', parts: toParts(o.parts) }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: o.schema, thinkingConfig: { thinkingLevel: level(o.effort) } },
  });
  usageOf(r, usage);
  try { return { data: JSON.parse(textOf(r)) as T, usage }; }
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
  const base = {
    systemInstruction: { parts: [{ text: o.system }] },
    tools: [{ functionDeclarations: o.tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
    generationConfig: { thinkingConfig: { thinkingLevel: level(o.effort) } },
  };
  // deno-lint-ignore no-explicit-any
  const contents: any[] = [{ role: 'user', parts: [{ text: o.question }] }];
  let r = await post({ ...base, contents });
  usageOf(r, usage);
  let calls = 0;
  for (let round = 0; round < (o.maxRounds ?? 8); round++) {
    const fc = partsOf(r).filter(p => p.functionCall);
    if (!fc.length) break;
    contents.push(r.candidates[0].content);              // unchanged: keeps thought signatures
    const replies = [];
    for (const p of fc) {
      calls++;
      let result: unknown;
      try { result = await o.run(p.functionCall.name, p.functionCall.args ?? {}); }
      catch (e) { result = { error: e instanceof Error ? e.message : String(e) }; }
      const out = JSON.stringify(result);
      replies.push({ functionResponse: { name: p.functionCall.name, ...(p.functionCall.id ? { id: p.functionCall.id } : {}),
        response: { output: out.length > 60000 ? `${out.slice(0, 60000)}…(cut)` : JSON.parse(out) } } });
    }
    contents.push({ role: 'user', parts: replies });
    r = await post({ ...base, contents });
    usageOf(r, usage);
  }
  return { text: textOf(r).trim(), usage, toolCalls: calls };
}
