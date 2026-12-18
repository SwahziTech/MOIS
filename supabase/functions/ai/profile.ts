// Company AI profile (167, 2026-12-18): what the AI knows about THIS company's business — its own data, not code.
// The user: "same AI, different data according to the nature of their business". About text + catalogue summary.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import type { Coder } from './coding.ts';

export type Profile = { about: string; catalogue: string; name: string };

export async function loadProfile(db: SupabaseClient, orgName: string): Promise<Profile> {
  const { data } = await db.from('ai_profile').select('about, catalogue_text').maybeSingle();
  return { about: data?.about ?? '', catalogue: data?.catalogue_text ?? '', name: orgName };
}

/** The profile as a prompt block (names coded). */
export function profileBlock(p: Profile, coder: Coder) {
  const parts = [`COMPANY: ${p.name}.`];
  if (p.about.trim()) parts.push(`ABOUT THE BUSINESS (written by the company):\n${coder.text(p.about.trim())}`);
  if (p.catalogue.trim()) parts.push(`PRODUCT CATALOGUE (from the company's public catalogue; its prices are list prices — MOIS price lists win if they differ):\n${p.catalogue.trim()}`);
  if (parts.length === 1) parts.push('No business profile written yet — learn the business from its records.');
  return `\n${parts.join('\n\n')}\n`;
}
