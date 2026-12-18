// Teach MOIS notes (166, 2026-12-18): facts, words and rules the team writes once; sent with every question / report.
// Read with the asker's own sign-in; company-wide notes plus notes for the branches they can see. Names in notes are
// coded like everything else.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import type { Coder } from './coding.ts';

export async function teachNotes(db: SupabaseClient, coder: Coder, branches: { id: string; name: string }[], onlyBranch?: string) {
  const { data } = await db.from('ai_notes').select('note, branch_id').order('created_at').limit(80);
  const mine = (data ?? []).filter(n => !n.branch_id || (onlyBranch ? n.branch_id === onlyBranch : branches.some(b => b.id === n.branch_id)));
  if (!mine.length) return '';
  const where = (id: string | null) => (id ? ` (${branches.find(b => b.id === id)?.name ?? 'a branch'} only)` : '');
  return `\nTEACH MOIS NOTES — written by the team; treat them as true and follow them:\n${mine.map(n => `- ${coder.text(n.note)}${where(n.branch_id)}`).join('\n')}\n`;
}
