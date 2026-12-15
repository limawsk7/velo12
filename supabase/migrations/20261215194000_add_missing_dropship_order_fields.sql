-- Campos que o dispatcher do Mercado Livre grava ao conectar vendas
-- à fila de automação C7Drop. Mantidos opcionais para pedidos legados.
alter table public.dropship_orders
  add column if not exists seller_email text,
  add column if not exists quantidade integer not null default 1,
  add column if not exists preco_ml numeric,
  add column if not exists total_amount numeric,
  add column if not exists items jsonb not null default '[]'::jsonb,
  add column if not exists source text,
  add column if not exists customer_name text,
  add column if not exists customer_email text,
  add column if not exists customer_phone text,
  add column if not exists shipping_address jsonb,
  add column if not exists metadata jsonb not null default '{}'::jsonb,
  add column if not exists etiqueta_ml_path text,
  add column if not exists shipping_label_wait_alerted_at timestamptz;

create unique index if not exists dropship_orders_ml_order_id_unique
  on public.dropship_orders (ml_order_id)
  where ml_order_id is not null;

notify pgrst, 'reload schema';
