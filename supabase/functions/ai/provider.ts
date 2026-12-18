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
// free models get busy: when the first is busy or slow, the second answers (2026-12-18, the user: "U TAKE LONG Y?")
// photos: the strong models first (handwriting); text jobs: the fast lite models first (questions, reports)
const FOR_PHOTOS = [MODEL, 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const FOR_TEXT = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', MODEL, 'gemini-3.6-flash'];
const api = (m: string) => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
const WAIT_MS = 20000;   // a first try at most this long before the next model (the server stops at 150 s)
const NEXT_WAIT_MS = 30000;   // later rounds of the same conversation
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
const busy = (status: number, msg: string) => status === 503 || status === 500 || /high demand|overloaded|unavailable/i.test(msg);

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
async function postTo(model: string, body: Record<string, unknown>, wait = WAIT_MS): Promise<any> {
  let res: Response;
  try {
    res = await fetch(api(model), {
      method: 'POST',
      headers: { 'x-goog-api-key': key(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(wait),
    });
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw Object.assign(new ProviderError(504, 'The AI took too long. Try again.'), { busy: true });
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text)?.error?.message ?? msg; } catch { /* plain text */ }
    if (busy(res.status, msg)) throw Object.assign(new ProviderError(503, 'The free AI is busy right now. Try again in a minute.'), { busy: true });
    if (res.status === 429) throw Object.assign(new ProviderError(429, 'The free AI allowance is used up for now. Try again later.'), { busy: true });
    throw new ProviderError(res.status === 401 || res.status === 403 ? 503 : 502, `AI service: ${msg}`);
  }
  return JSON.parse(text);
}

/** First request of a job: tries each free model in turn while they are busy; returns the model that answered. */
// deno-lint-ignore no-explicit-any
async function postFirst(body: Record<string, unknown>, models: string[]): Promise<{ r: any; model: string }> {
  let last: unknown;
  for (const model of models) {
    try { return { r: await postTo(model, body), model }; }
    catch (e) { last = e; if (!(e as { busy?: boolean }).busy) throw e; }
  }
  throw last;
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
  const r = await postFirst({
    systemInstruction: { parts: [{ text: o.system }] },
    contents: [{ role: 'user', parts: toParts(o.parts) }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: o.schema, thinkingConfig: { thinkingLevel: level(o.effort) } },
  }, o.parts.some(p => p.type === 'image') ? FOR_PHOTOS : FOR_TEXT).then(x => x.r);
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
  const started = Date.now();
  let calls = 0; let last: unknown;
  // one model keeps the whole conversation (its thought signatures only work with itself); if it gets busy part-way,
  // the question starts again on the next free model, while time allows (the server stops at 150 s)
  for (const model of FOR_TEXT) {
    if (Date.now() - started > 100000) break;
    // deno-lint-ignore no-explicit-any
    const contents: any[] = [{ role: 'user', parts: [{ text: o.question }] }];
    try {
      let r = await postTo(model, { ...base, contents });
      usageOf(r, usage);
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
        // last allowed round: no more look-ups, the model must answer with what it has
        const lastRound = round === (o.maxRounds ?? 8) - 1;
        r = await postTo(model, { ...base, contents, ...(lastRound ? { toolConfig: { functionCallingConfig: { mode: 'NONE' } } } : {}) }, NEXT_WAIT_MS);
        usageOf(r, usage);
      }
      if (!textOf(r).trim() && !partsOf(r).some(p => p.functionCall)) {
        // the model went quiet: ask once more for the written answer
        contents.push(r.candidates?.[0]?.content ?? { role: 'model', parts: [{ text: '' }] });
        contents.push({ role: 'user', parts: [{ text: 'Write your answer now from what you found.' }] });
        r = await postTo(model, { ...base, contents, toolConfig: { functionCallingConfig: { mode: 'NONE' } } }, NEXT_WAIT_MS);
        usageOf(r, usage);
      }
      return { text: textOf(r).trim(), usage, toolCalls: calls };
    } catch (e) {
      last = e;
      if (!(e as { busy?: boolean }).busy) throw e;
    }
  }
  throw last ?? new ProviderError(503, 'The free AI is busy right now. Try again in a minute.');
}
