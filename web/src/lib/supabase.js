import { createClient } from '@supabase/supabase-js';

const supabaseUrl  = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnon) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local');
}

// database answers are never reused from the browser's store: a saved error or old figures would keep showing
// (2026-12-16: a 300 error saved during a database change kept the Products page broken after the fix)
const freshFetch = (input, init) => fetch(input, { ...init, cache: 'no-store' });
export const supabase = createClient(supabaseUrl, supabaseAnon, { global: { fetch: freshFetch } });
