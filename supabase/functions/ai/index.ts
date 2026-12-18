// ai — the one server door for MOIS's AI jobs (2026-12-18). The app calls only this; the key stays here.
//
// POST { job: 'read_page',    kind, images: [dataUrl...] }      needs ai.use     (BM, Secretary, Directors, Tech admin)
// POST { job: 'ask',          question, history? }               needs ai.use; ai.analysis adds plans/projections
// POST { job: 'daily_report', branch_id, day, sent? }           needs ai.use (figures read as the caller)
// POST { job: 'catalogue',    url }                           needs ai.teach (saved only for a company-wide teacher)
// POST { job: 'status' }                                         is the AI set up? (no AI call)
//
// Every call is logged in ai_usage (who, job, tokens, cost) — read by directors / tech admin.
// Folder layout: provider.ts = the only file that knows the AI company; jobs/* = one file a job.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { MODEL, ProviderError, isReady, type Usage } from './provider.ts';
import { readPage } from './jobs/readPage.ts';
import { ask } from './jobs/ask.ts';
import { dailyReport } from './jobs/dailyReport.ts';
import { readCatalogue } from './jobs/catalogue.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
// photos can't be coded (names are in the picture); the user still wants them read by the AI (2026-12-18: "photos also use ai").
// Secret AI_PHOTOS = off turns photo reading off again (free reader only).
const photosOn = () => Deno.env.get('AI_PHOTOS') !== 'off';
const DAILY_LIMIT = 300;   // AI calls a person a day — a guard against a runaway bill

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const ROLE_WORDS: Record<string, string> = {
  owner: 'Technical admin', director: 'Director', branch_manager: 'Branch manager', secretary: 'Secretary',
  storekeeper: 'Storekeeper', sales_user: 'Sales user', production_user: 'Production user',
};

async function getCaller(req: Request) {
  const auth = req.headers.get('Authorization') ?? '';
  // the caller's own client: every read in a job goes through their read rules
  const db = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) throw new HttpError(401, 'Not signed in.');
  const { data: profile } = await admin.from('profiles').select('organization_id, status').eq('id', user.id).maybeSingle();
  if (!profile?.organization_id || profile.status === 'inactive') throw new HttpError(403, 'No active company.');
  const orgId = profile.organization_id as string;
  const { data: grants, error: gErr } = await admin
    .from('user_roles')
    .select('branch_id, warehouse_id, role:roles!inner(name, organization_id, role_permissions(permission:permissions(code)))')
    .eq('user_id', user.id).eq('organization_id', orgId);
  if (gErr) throw gErr;
  const perms = new Set<string>(); const roles: string[] = [];
  for (const g of grants ?? []) {
    // deno-lint-ignore no-explicit-any
    const role = (g as any).role;
    if (role?.organization_id !== orgId) continue;
    roles.push(role.name);
    // deno-lint-ignore no-explicit-any
    for (const rp of role.role_permissions ?? []) if ((rp as any).permission?.code) perms.add((rp as any).permission.code);
  }
  const [{ data: branches }, { data: org }] = await Promise.all([
    db.from('branches').select('id, name').order('name'),
    admin.from('organizations').select('name').eq('id', orgId).maybeSingle(),
  ]);
  return { userId: user.id, orgId, orgName: org?.name ?? '', db, perms, role: roles.map(r => ROLE_WORDS[r] ?? r).join(' / ') || 'user', branches: branches ?? [] };
}

async function log(c: { userId: string; orgId: string }, job: string, usage: Usage | null, ok: boolean, note = '') {
  await admin.from('ai_usage').insert({
    organization_id: c.orgId, user_id: c.userId, job, model: MODEL, ok,
    input_tokens: usage?.input ?? 0, output_tokens: usage?.output ?? 0, cost_usd: usage?.costUsd ?? 0, note: note.slice(0, 300),
  });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  let caller: Awaited<ReturnType<typeof getCaller>> | null = null;
  let job = '';
  try {
    caller = await getCaller(req);
    const body = await req.json().catch(() => ({}));
    job = String(body.job ?? '');
    if (job === 'status') return json(200, { ready: isReady(), photos: photosOn(), teach: caller.perms.has('ai.teach'), allowed: caller.perms.has('ai.use'), analysis: caller.perms.has('ai.analysis') });
    if (!caller.perms.has('ai.use')) throw new HttpError(403, 'The AI is not open to your role.');

    const since = new Date(Date.now() - 864e5).toISOString();
    const { count } = await admin.from('ai_usage').select('id', { count: 'exact', head: true }).eq('user_id', caller.userId).gte('created_at', since);
    if ((count ?? 0) >= DAILY_LIMIT) throw new HttpError(429, `You have used the AI ${DAILY_LIMIT} times today. Try again tomorrow.`);

    const today = new Date(Date.now() + 3 * 36e5).toISOString().slice(0, 10);   // Tanzania, UTC+3
    if (job === 'read_page') {
      if (!photosOn()) throw new HttpError(403, 'Photos are read by the free reader (AI photo reading is off).');
      const { result, usage } = await readPage({ kind: String(body.kind ?? ''), images: body.images ?? [] });
      await log(caller, job, usage, true, `${result.rows.length} rows`);
      return json(200, result);
    }
    if (job === 'ask') {
      const r = await ask({ question: body.question, history: body.history }, {
        db: caller.db, role: caller.role, analysis: caller.perms.has('ai.analysis'), branches: caller.branches, today, orgName: caller.orgName,
      });
      await log(caller, job, r.usage, true, `${r.toolCalls} look-ups: ${r.used.join(', ')}`);
      return json(200, { answer: r.answer });
    }
    if (job === 'daily_report') {
      const b = caller.branches.find(x => x.id === body.branch_id);
      if (!b) throw new HttpError(403, 'Not your branch.');
      const { result, usage } = await dailyReport({ branchId: b.id, branch: b.name, day: String(body.day ?? today), sent: body.sent }, caller.db);
      await log(caller, job, usage, true);
      return json(200, result);
    }
    if (job === 'catalogue') {
      if (!caller.perms.has('ai.teach')) throw new HttpError(403, 'Only directors can set the catalogue.');
      const { result, usage } = await readCatalogue({ url: body.url }, caller.db);
      await log(caller, job, usage, true, `${result.catalogue.length} chars`);
      return json(200, result);
    }
    throw new HttpError(400, 'Unknown job.');
  } catch (e) {
    const status = e instanceof HttpError || e instanceof ProviderError ? e.status : 500;
    const message = e instanceof Error ? e.message : String(e);
    if (caller && job && job !== 'status' && status !== 403 && status !== 429) await log(caller, job, null, false, message).catch(() => {});
    return json(status, { error: status === 500 ? `Something went wrong: ${message}` : message });
  }
});
