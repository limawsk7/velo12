-- Repair ranking tables/RPC and AI influencer library storage.
create table if not exists public.trending_products_real (
  id uuid primary key default gen_random_uuid(), ml_item_id text not null unique,
  ml_permalink text, ali_product_id text, ali_url text, title text not null,
  image text, images jsonb not null default '[]'::jsonb, category text, brand text,
  sell_price_brl numeric(12,2), ali_cost_usd numeric(12,2), cost_price_brl numeric(12,2),
  margin_percent numeric(8,2), markup numeric(10,3), sold_quantity_total integer not null default 0,
  sold_quantity_month_estimate integer not null default 0, rating numeric(3,2),
  match_confidence text, stock_quantity integer, updated_at timestamptz not null default now()
);
create index if not exists trending_products_real_category_updated_idx on public.trending_products_real(category, updated_at desc);
create index if not exists trending_products_real_demand_idx on public.trending_products_real(sold_quantity_month_estimate desc);
create table if not exists public.trending_products_staging (
  id uuid primary key default gen_random_uuid(), ml_item_id text not null, ml_permalink text,
  ali_product_id text, ali_url text, title text not null, image text,
  images jsonb not null default '[]'::jsonb, category text, brand text,
  sell_price_brl numeric(12,2), ali_cost_usd numeric(12,2), sold_quantity_total integer not null default 0,
  match_confidence text, similarity_score numeric(8,4), reason text, created_at timestamptz not null default now()
);
create index if not exists trending_products_staging_created_idx on public.trending_products_staging(created_at desc);
create table if not exists public.trending_products_history (
  id uuid primary key default gen_random_uuid(),
  trending_product_id uuid not null references public.trending_products_real(id) on delete cascade,
  snapshot_date date not null, sell_price_brl numeric(12,2), sold_quantity_total integer,
  margin_percent numeric(8,2), created_at timestamptz not null default now(),
  unique(trending_product_id, snapshot_date)
);
alter table public.trending_products_real enable row level security;
alter table public.trending_products_staging enable row level security;
alter table public.trending_products_history enable row level security;
drop policy if exists "trending_products_real_read_authenticated" on public.trending_products_real;
create policy "trending_products_real_read_authenticated" on public.trending_products_real for select to authenticated using (true);
grant select on public.trending_products_real to authenticated;
grant all on public.trending_products_real to service_role;
grant all on public.trending_products_staging to service_role;
grant all on public.trending_products_history to service_role;
create or replace function public.get_trending_products(
  niche text default null, period text default 'week', sort_by text default 'demand',
  page integer default 1, page_size integer default 20
)
returns table (
  id text, title text, image text, images jsonb, category text, brand text,
  suggested_price numeric, cost_price numeric, original_price numeric, margin_percent numeric,
  rating numeric, orders_count bigint, stock_quantity integer, scraped_at timestamptz,
  demand_score numeric, margin_score numeric, ease_score numeric, viral_score numeric,
  score numeric, velo_orders_count bigint, velo_units_sold bigint, velo_revenue numeric,
  velo_publications_count bigint, velo_recent_orders bigint, external_sales bigint, total_count bigint
)
language sql stable security invoker set search_path = public
as $$
  with prepared as (
    select p.*,
      coalesce(p.sold_quantity_month_estimate, p.sold_quantity_total, 0)::numeric as demand_value,
      coalesce(p.margin_percent, 0)::numeric as margin_value,
      (least(100::numeric, coalesce(p.sold_quantity_month_estimate, p.sold_quantity_total, 0)::numeric / 10)
       + greatest(0::numeric, coalesce(p.margin_percent, 0)::numeric) * 0.6) as ranking_score
    from public.trending_products_real p
    where (niche is null or p.category = niche)
      and case lower(coalesce(period, 'week'))
        when 'today' then p.updated_at >= now() - interval '1 day'
        when 'month' then p.updated_at >= now() - interval '30 days'
        else p.updated_at >= now() - interval '7 days'
      end
  ), counted as (select prepared.*, count(*) over () as row_count from prepared)
  select c.id::text, c.title, c.image, c.images, c.category, c.brand,
    c.sell_price_brl, c.cost_price_brl, c.sell_price_brl, c.margin_percent, c.rating,
    c.sold_quantity_month_estimate::bigint, c.stock_quantity, c.updated_at,
    c.demand_value, c.margin_value,
    case when c.cost_price_brl > 0 then greatest(0, 100 - (c.cost_price_brl / nullif(c.sell_price_brl, 0) * 100)) else 0 end,
    c.demand_value, c.ranking_score, 0::bigint, 0::bigint, 0::numeric, 0::bigint, 0::bigint,
    c.sold_quantity_total::bigint, c.row_count
  from counted c
  order by
    case when lower(coalesce(sort_by, 'demand')) = 'score' then c.ranking_score end desc nulls last,
    case when lower(coalesce(sort_by, 'demand')) = 'demand' then c.demand_value end desc nulls last,
    case when lower(coalesce(sort_by, 'demand')) = 'margin' then c.margin_value end desc nulls last,
    case when lower(coalesce(sort_by, 'demand')) = 'rating' then c.rating end desc nulls last,
    case when lower(coalesce(sort_by, 'demand')) = 'price_asc' then c.sell_price_brl end asc nulls last,
    case when lower(coalesce(sort_by, 'demand')) = 'price_desc' then c.sell_price_brl end desc nulls last,
    c.updated_at desc
  limit greatest(1, least(coalesce(page_size, 20), 100))
  offset (greatest(coalesce(page, 1), 1) - 1) * greatest(1, least(coalesce(page_size, 20), 100));
$$;
grant execute on function public.get_trending_products(text,text,text,integer,integer) to authenticated;
create table if not exists public.ai_characters (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  name text not null, mode text not null default 'full', image_url text,
  attributes jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists ai_characters_user_created_idx on public.ai_characters(user_id, created_at desc);
alter table public.ai_characters enable row level security;
drop policy if exists "ai_characters_select_own" on public.ai_characters;
create policy "ai_characters_select_own" on public.ai_characters for select to authenticated using (auth.uid() = user_id);
grant select on public.ai_characters to authenticated;
grant all on public.ai_characters to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('ai-characters','ai-characters',false,10485760,array['image/png','image/jpeg','image/webp'])
on conflict(id) do update set public=false;
drop policy if exists "ai_characters_storage_select_own" on storage.objects;
create policy "ai_characters_storage_select_own" on storage.objects for select to authenticated
using(bucket_id='ai-characters' and (storage.foldername(name))[1]=auth.uid()::text);
