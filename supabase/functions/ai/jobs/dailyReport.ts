// daily_report: writes the day's report from what MOIS recorded, and (optionally) explains how a report sent
// on WhatsApp differs (2026-12-18). The figures come from the page the person already has open (read with
// their own sign-in), so nothing extra is fetched here. The model writes words; it never changes figures.
import { askForJson, type Usage } from '../provider.ts';

const SYSTEM = `You write the daily report for a concrete products factory branch in Tanzania, from the figures MOIS recorded.
Style: like the branch's WhatsApp report — short lines, Swahili headings with English product names, e.g.
"RIPOTI YA <BRANCH> TAREHE dd/mm/yyyy", "UZALISHAJI" (production: product — pieces, cement bags, leftovers/mabaki),
"MAUZO" (sales: item — quantity — amount, then total and how it was paid), "MATUMIZI" (expenses), "STOO" (stock notes).
Use only the figures given; never invent one. Money as "Tsh 1,250,000". Leave out a section that has no figures.
If a sent report is given, list each real difference between it and MOIS in "differences" (what the report says, what MOIS has,
and the likely reason in a few words, e.g. "not yet recorded in MOIS", "different product name", "typing slip"). Ignore wording-only differences.`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['report', 'differences'],
  properties: {
    report: { type: 'string' },
    differences: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['item', 'report', 'mois', 'reason'],
        properties: { item: { type: 'string' }, report: { type: 'string' }, mois: { type: 'string' }, reason: { type: 'string' } },
      },
    },
  },
};

export type ReportResult = { report: string; differences: { item: string; report: string; mois: string; reason: string }[] };

export async function dailyReport(p: { branch: string; day: string; facts: unknown; sent?: string }): Promise<{ result: ReportResult; usage: Usage }> {
  const facts = JSON.stringify(p.facts ?? {});
  if (facts.length > 120000) throw new Error('Too many figures for one day.');
  const text = `Branch: ${p.branch}\nDay: ${p.day}\nMOIS figures (JSON):\n${facts}` + (p.sent?.trim() ? `\n\nReport sent on WhatsApp:\n${p.sent.slice(0, 20000)}` : '');
  const { data, usage } = await askForJson<ReportResult>({ system: SYSTEM, parts: [{ type: 'text', text }], schemaName: 'daily_report', schema: SCHEMA, effort: 'low' });
  return { result: data, usage };
}
