// builds the cross-company attack test: as the test company's owner, call functions on Stumarcot's records.
// Everything rolls back: the last statement raises an error carrying the results.
const fs = require('fs');
// usage: node cross_company_attack.js <victim company name> <attacker first name> > attack.sql
//        npx supabase db query --linked -f attack.sql   (always rolls back; the error message is the result:
//        leaks=0 means the attacker could neither change nor read anything of the victim company)
const VICTIM = process.argv[2], ATTACKER = process.argv[3];
if (!VICTIM || !ATTACKER) { console.error('usage: node cross_company_attack.js <victim company> <attacker first name>'); process.exit(1); }
const withFix = false;
const mig = withFix ? fs.readFileSync('C:/Users/HPnew/Desktop/MOIS/Web/supabase/migrations/20261201000148_strict_tenant_separation.sql', 'utf8') : '';
const T = [
  // [label, sql using ids from GUCs]
  ['has_permission_at on Stumarcot branch', `IF public.has_permission_at('sales.create', b, NULL) THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['set_expense_date', `PERFORM public.set_expense_date(x_exp, '2026-11-02');`],
  ['set_expense_machine', `PERFORM public.set_expense_machine(x_exp, NULL);`],
  ['set_cash_request_widths', `PERFORM public.set_cash_request_widths(x_cr, '{"x":1}'::jsonb);`],
  ['delete_cash_request', `PERFORM public.delete_cash_request(x_cr);`],
  ['reopen_cash_request', `PERFORM public.reopen_cash_request(x_cr);`],
  ['set_sale_stage', `PERFORM public.set_sale_stage(x_sale, 'order', '{}'::jsonb);`],
  ['record_sale_payment', `PERFORM public.record_sale_payment(x_sale, '{"amount":1,"method":"cash"}'::jsonb);`],
  ['correct_sale', `PERFORM public.correct_sale(x_sale, '{}'::jsonb, 'test');`],
  ['set_supplier_pay_to', `PERFORM public.set_supplier_pay_to(x_sup, 'X', '1', 'Y');`],
  ['set_branch_vat_rate', `PERFORM public.set_branch_vat_rate(b, 0);`],
  ['release_production_batch', `PERFORM public.release_production_batch(x_batch, '{}'::jsonb);`],
  ['reverse_inventory_movement', `PERFORM public.reverse_inventory_movement(x_mov, 'test');`],
  ['update_purchase', `PERFORM public.update_purchase(x_pur, '{}'::jsonb);`],
  ['record_purchase_payment', `PERFORM public.record_purchase_payment(x_pur, '{"amount":1}'::jsonb);`],
  ['delete_purchase', `PERFORM public.delete_purchase(x_pur, 'test', false);`],
  ['void_power_token', `PERFORM public.void_power_token(x_tok, 'test');`],
  ['correct_power_reading', `PERFORM public.correct_power_reading(x_read, '{}'::jsonb);`],
  ['add_production_person', `PERFORM public.add_production_person(b, 'Test Person');`],
  ['READ product_costing rows', `IF (SELECT count(*) FROM public.product_costing(b) x) > 0 THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['READ costing_outputs rows', `IF (SELECT count(*) FROM public.costing_outputs(b, '2026-10-01', '2026-11-30') x) > 0 THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['READ sales_availability rows', `IF (SELECT count(*) FROM public.sales_availability(b, NULL) x) > 0 THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['READ product_yield_per_unit rows', `IF (SELECT count(*) FROM public.product_yield_per_unit(b) x) > 0 THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['DIRECT update customers', `UPDATE public.customers SET name = name WHERE organization_id = so; GET DIAGNOSTICS n = ROW_COUNT; IF n > 0 THEN RAISE EXCEPTION 'LEAK'; END IF;`],
  ['DIRECT insert expense category', `INSERT INTO public.expense_categories (organization_id, name) VALUES (so, 'Zz');`],
];
const ids = `
SELECT set_config('t.so', (SELECT id::text FROM organizations WHERE name = '${VICTIM.replace(/'/g, "''")}' LIMIT 1), true);
SELECT set_config('t.att', (SELECT id::text FROM profiles WHERE first_name = '${ATTACKER.replace(/'/g, "''")}'), true);
SELECT set_config('t.b', (SELECT id::text FROM branches WHERE organization_id::text = current_setting('t.so') ORDER BY name LIMIT 1), true);
${[['exp','expenses'],['cr','cash_requests'],['sale','sales'],['sup','suppliers'],['batch','production_batches'],['mov','inventory_transactions'],['pur','purchases'],['tok','power_tokens'],['read','power_readings']]
  .map(([k,t]) => `SELECT set_config('t.${k}', coalesce((SELECT id::text FROM ${t} WHERE organization_id::text = current_setting('t.so') LIMIT 1), ''), true);`).join('\n')}
`;
const asAttacker = `
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('t.att'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('t.att'), true);
SET LOCAL ROLE authenticated;
`;
const g = k => `nullif(current_setting('t.${k}'), '')::uuid`;
const body = `
DO $t$
DECLARE
  so uuid := ${g('so')}; b uuid := ${g('b')}; x_exp uuid := ${g('exp')}; x_cr uuid := ${g('cr')}; x_sale uuid := ${g('sale')};
  x_sup uuid := ${g('sup')}; x_batch uuid := ${g('batch')}; x_mov uuid := ${g('mov')}; x_pur uuid := ${g('pur')};
  x_tok uuid := ${g('tok')}; x_read uuid := ${g('read')}; n bigint; out text := ''; t text; leaks int := 0;
BEGIN
  out := 'attacker org=' || coalesce(public.get_my_org_id()::text, 'none') || ' | ';
${T.map(([l, s]) => {
  // a probe raises LEAK when it finds something (passing quietly = safe); an attack must be refused
  const probe = s.includes('LEAK');
  const L = `'${l.replace(/'/g, "''")}'`;
  const ok = probe ? `out := out || ${L} || ': ok; ';` : `out := out || ${L} || ': WENT THROUGH; '; leaks := leaks + 1;`;
  return `  BEGIN ${s} ${ok}
  EXCEPTION WHEN others THEN IF SQLERRM = 'LEAK' THEN out := out || ${L} || ': LEAK; '; leaks := leaks + 1;
    ELSE out := out || ${L} || ': blocked (' || left(SQLERRM, 45) || '); '; END IF; END;`;
}).join('\n')}
  -- every company table, read straight (row rules)
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema='public' AND tb.table_name=c.table_name AND tb.table_type='BASE TABLE'
           WHERE c.table_schema='public' AND c.column_name='organization_id' LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE organization_id = $1', t) INTO n USING so;
    IF n > 0 THEN out := out || 'READ ' || t || ': ' || n || ' ROWS SEEN; '; leaks := leaks + 1; END IF;
  END LOOP;
  RAISE EXCEPTION 'RESULT leaks=% || %', leaks, out;
END
$t$;`;
process.stdout.write(`BEGIN;
${mig}\n${ids}\n${asAttacker}\n${body}\n`);
