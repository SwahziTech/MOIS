-- 164 (2026-12-17): faster read rules for stock movements and sales.
-- The rules called has_permission_at() for every row (stock_balances was ~0.5 s a call, 31k calls). The same
-- answer is now worked out once per query: the branches where the caller holds the permission (company-wide
-- grant = every branch of the company; branch grant = that branch) and the stores granted on their own.
-- Same result as has_permission_at(code, branch, store): own company only, role of the own company.

create or replace function public.my_branch_grants(p_code text)
returns uuid[] language sql stable security definer set search_path to 'public' as $$
  with g as (
    select ur.branch_id, ur.warehouse_id
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id and r.organization_id = ur.organization_id
    join public.role_permissions rp on rp.role_id = r.id
    join public.permissions p on p.id = rp.permission_id and p.code = p_code
    where ur.user_id = auth.uid() and ur.organization_id = public.get_my_org_id()
  )
  select case
    when exists (select 1 from g where branch_id is null and warehouse_id is null)
      then coalesce((select array_agg(b.id) from public.branches b where b.organization_id = public.get_my_org_id()), '{}')
    else coalesce((select array_agg(distinct g.branch_id) from g join public.branches b on b.id = g.branch_id
                   where g.warehouse_id is null and b.organization_id = public.get_my_org_id()), '{}')
  end
$$;

create or replace function public.my_store_grants(p_code text)
returns uuid[] language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(distinct ur.warehouse_id), '{}')
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id and r.organization_id = ur.organization_id
  join public.role_permissions rp on rp.role_id = r.id
  join public.permissions p on p.id = rp.permission_id and p.code = p_code
  join public.warehouses w on w.id = ur.warehouse_id and w.organization_id = public.get_my_org_id()
  where ur.user_id = auth.uid() and ur.organization_id = public.get_my_org_id()
$$;

grant execute on function public.my_branch_grants(text) to authenticated;
grant execute on function public.my_store_grants(text) to authenticated;

-- (select …) makes each a one-off for the query instead of a call per row
drop policy if exists "inv_tx: read where allowed" on public.inventory_transactions;
create policy "inv_tx: read where allowed" on public.inventory_transactions for select using (
  organization_id = (select public.get_my_org_id())
  and (branch_id = any (coalesce((select public.my_branch_grants('inventory.view')), '{}'))
       or warehouse_id = any (coalesce((select public.my_store_grants('inventory.view')), '{}')))
);

drop policy if exists "sales: read at branch" on public.sales;
create policy "sales: read at branch" on public.sales for select using (
  organization_id = (select public.get_my_org_id())
  and branch_id = any (coalesce((select public.my_branch_grants('sales.view')), '{}'))
);

drop policy if exists "sale_lines: read with the sale" on public.sale_lines;
create policy "sale_lines: read with the sale" on public.sale_lines for select using (
  organization_id = (select public.get_my_org_id())
  and exists (select 1 from public.sales s where s.id = sale_lines.sale_id
              and s.branch_id = any (coalesce((select public.my_branch_grants('sales.view')), '{}')))
);

drop policy if exists "sale_payments: read with the sale" on public.sale_payments;
create policy "sale_payments: read with the sale" on public.sale_payments for select using (
  organization_id = (select public.get_my_org_id())
  and exists (select 1 from public.sales s where s.id = sale_payments.sale_id
              and s.branch_id = any (coalesce((select public.my_branch_grants('sales.view')), '{}')))
);

-- the stock rows a branch/store reads, in the order the balances group them
create index if not exists idx_inv_tx_branch on public.inventory_transactions (branch_id, warehouse_id);
create index if not exists idx_sales_branch on public.sales (branch_id);

notify pgrst, 'reload schema';
