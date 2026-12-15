alter table public.orders
  add column if not exists quantity integer not null default 1,
  add column if not exists total_amount numeric;

update public.orders
set total_amount = sale_price * greatest(coalesce(quantity, 1), 1)
where total_amount is null;

create unique index if not exists orders_user_platform_external_unique
  on public.orders (user_id, platform, external_order_id);

alter table public.orders enable row level security;

drop policy if exists "users read own orders" on public.orders;
create policy "users read own orders"
  on public.orders
  for select
  to authenticated
  using ((select auth.uid()) = user_id);
