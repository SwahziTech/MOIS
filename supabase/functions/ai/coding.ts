// Name coding (2026-12-18, the user: "lets code such that real datas are coded").
// People's names and phone numbers never leave MOIS: customers, suppliers, staff and walk-in buyers become codes
// (CUST-007, SUPP-002, STAFF-011, PHONE-004) before anything goes to the AI, and the codes in its answer are turned
// back into the real names here. Figures, products, dates and branch names go as they are (agreed 2026-11-13).
// One Coder lives for one request only; codes are not stored anywhere.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';

type Kind = 'CUST' | 'SUPP' | 'STAFF' | 'PHONE';
const PHONE_RE = /(?:\+?255|\b0)\s?[67](?:[\s-]?\d){8}\b/g;   // 0712345678, 0712 345 678, +255 712-345-678
const CODE_RE = /\b(CUST|SUPP|STAFF|PHONE)-\d{3,}\b/g;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export class Coder {
  private toCode = new Map<string, string>();       // kind|normalised real → code
  private toReal = new Map<string, string>();       // code → real (as first seen)
  private count: Record<Kind, number> = { CUST: 0, SUPP: 0, STAFF: 0, PHONE: 0 };
  private known: { re: RegExp; real: string; kind: Kind }[] = [];

  /** The code for a real value (made on first sight). Empty values stay empty. */
  code(real: unknown, kind: Kind): string {
    const s = String(real ?? '').trim();
    if (!s) return s;
    const k = `${kind}|${kind === 'PHONE' ? s.replace(/\D/g, '').slice(-9) : norm(s)}`;
    let c = this.toCode.get(k);
    if (!c) { c = `${kind}-${String(++this.count[kind]).padStart(3, '0')}`; this.toCode.set(k, c); this.toReal.set(c, s); }
    return c;
  }

  /** Learns the company's names so they can be found inside free text (questions, pasted reports). */
  async learn(db: SupabaseClient) {
    const [c, s, st] = await Promise.all([
      db.from('customers').select('name, phone'),
      db.from('suppliers').select('name, phone'),
      db.from('staff').select('full_name, phone'),
    ]);
    const add = (name: unknown, kind: Kind) => {
      const n = String(name ?? '').trim();
      if (n.length < 3) return;
      this.known.push({ re: new RegExp(`(?<![\\p{L}\\d])${esc(n).replace(/\s+/g, '\\s+')}(?![\\p{L}\\d])`, 'giu'), real: n, kind });
    };
    for (const r of c.data ?? []) add(r.name, 'CUST');
    for (const r of s.data ?? []) add(r.name, 'SUPP');
    for (const r of st.data ?? []) add(r.full_name, 'STAFF');
    this.known.sort((a, b) => b.real.length - a.real.length);   // longest first: "Juma Ali Store" before "Juma Ali"
  }

  /** Free text with every known name and every phone number replaced by codes. */
  text(t: string): string {
    let out = String(t ?? '');
    for (const k of this.known) out = out.replace(k.re, () => this.code(k.real, k.kind));
    return out.replace(PHONE_RE, m => this.code(m, 'PHONE'));
  }

  /** Codes back to real names, in text or anywhere inside an object. */
  restore<T>(v: T): T {
    if (typeof v === 'string') return v.replace(CODE_RE, m => this.toReal.get(m) ?? m) as T;
    if (Array.isArray(v)) return v.map(x => this.restore(x)) as T;
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.restore(x)])) as T;
    return v;
  }

  /** Coded copy of database rows: the given columns become codes of the given kind. */
  rows(rows: unknown, cols: Record<string, Kind>): unknown {
    if (!Array.isArray(rows)) return rows;
    return rows.map(r => {
      if (!r || typeof r !== 'object') return r;
      const o: Record<string, unknown> = { ...(r as Record<string, unknown>) };
      for (const [c, kind] of Object.entries(cols)) if (c in o && o[c] != null) o[c] = this.code(o[c], kind);
      return o;
    });
  }
}

/** Which columns hold people's names / phones, per table the AI may read. */
export const CODED: Record<string, Record<string, Kind>> = {
  customers: { name: 'CUST', phone: 'PHONE' },
  suppliers: { name: 'SUPP' },
  sales: { walk_in_name: 'CUST' },
};

export const CODE_NOTE = `People's names and phone numbers appear as codes (CUST-007 = a customer, SUPP-002 = a supplier,
STAFF-011 = a staff member, PHONE-004 = a phone number). Use the codes exactly as names in your answer and in tool filters
(e.g. filter customers by name eq "CUST-007"); never guess or invent real names.`;
