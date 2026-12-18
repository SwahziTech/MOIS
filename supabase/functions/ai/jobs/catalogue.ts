// catalogue: reads the company's catalogue link once and keeps a compact summary in ai_profile (167, 2026-12-18).
// Read on save / "Read again", not on every question — questions stay fast. Works for any company's catalogue page:
// visible text plus any product data written inside the page.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import { askForJson, type Usage } from '../provider.ts';

const SYSTEM = `You turn a company's product catalogue web page into a compact plain-text catalogue for a business assistant.
Keep every product. For each: category, name, sizes / thickness / strength, pieces per m² (if any), unit, colours, each
variant with its price (as written, "Tsh 26,000 per m²"), what it is used for, and where it is NOT available (branches).
Also list the categories, the branches and which regions each branch serves. Leave out phone numbers, design code and
anything that is not about the products. Plain text, short lines, no markdown.`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['catalogue'],
  properties: { catalogue: { type: 'string' } },
};

async function pageText(url: string) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.|\[)/.test(u.hostname)) throw new Error('Use a public https link.');
  const res = await fetch(u, { headers: { 'User-Agent': 'MOIS catalogue reader' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`The catalogue page answered ${res.status}.`);
  const html = (await res.text()).slice(0, 2_000_000);
  const visible = html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  // product data written inside the page (catalogue apps keep their products in a script)
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(s => s.length > 500);
  return `PAGE TEXT:\n${visible.slice(0, 20000)}\n\nPAGE DATA:\n${scripts.join('\n').slice(0, 110000)}`;
}

export async function readCatalogue(p: { url: string }, db: SupabaseClient): Promise<{ result: { catalogue: string; read_at: string }; usage: Usage }> {
  const url = String(p.url ?? '').trim();
  const text = await pageText(url);
  const { data, usage } = await askForJson<{ catalogue: string }>({ system: SYSTEM, parts: [{ type: 'text', text }], schemaName: 'catalogue', schema: SCHEMA, effort: 'low' });
  const catalogue = String(data.catalogue ?? '').trim().slice(0, 40000);
  if (catalogue.length < 50) throw new Error('No products could be read from that page.');
  const read_at = new Date().toISOString();
  // saved with the caller's own sign-in: only a company-wide teacher (Technical admin, Directors) may
  const { error } = await db.from('ai_profile').upsert({ catalogue_url: url, catalogue_text: catalogue, catalogue_read_at: read_at, updated_at: read_at }, { onConflict: 'organization_id' });
  if (error) throw new Error(/row-level|permission/i.test(error.message) ? 'Only directors can set the catalogue.' : error.message);
  return { result: { catalogue, read_at }, usage };
}
