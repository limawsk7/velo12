create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

alter table public.profiles
  add column if not exists plano_expires_at timestamptz,
  add column if not exists plano_source text not null default 'self';

update public.profiles
set plano_source = 'admin'
where lower(coalesce(plano, 'gratis')) not in ('gratis', 'free')
  and plano_expires_at is null
  and plano_source = 'self';

with chosen_cakto_order as (
  select distinct on (o.auth_user_id)
    o.auth_user_id, o.plan, o.expires_at
  from public.payment_orders o
  where o.provider = 'cakto'
    and o.status = 'paid'
    and o.auth_user_id is not null
  order by o.auth_user_id,
    case o.plan when 'business' then 3 when 'pro' then 2 when 'base' then 1 else 0 end desc,
    o.paid_at desc nulls last, o.created_at desc
)
update public.profiles p
set plano = c.plan, plano_expires_at = c.expires_at, plano_source = 'cakto', updated_at = now()
from chosen_cakto_order c
where p.user_id = c.auth_user_id and p.plano_source = 'cakto';

create or replace function public.guard_profile_entitlements()
returns trigger language plpgsql
set search_path = public, auth, pg_temp
as $$
declare jwt_role text := coalesce(auth.jwt() ->> 'role', '');
begin
  if jwt_role <> 'service_role' and current_user not in ('postgres', 'supabase_admin') then
    if tg_op = 'INSERT' then
      new.plano := 'gratis';
      new.is_admin := false;
      new.plano_expires_at := null;
      new.plano_source := 'self';
    elsif tg_op = 'UPDATE' then
      if new.plano is distinct from old.plano
        or new.is_admin is distinct from old.is_admin
        or new.plano_expires_at is distinct from old.plano_expires_at
        or new.plano_source is distinct from old.plano_source then
        raise exception 'Plano e permissões só podem ser alterados pelo Fornece Admin.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_profile_entitlements on public.profiles;
create trigger guard_profile_entitlements
before insert or update on public.profiles
for each row execute function public.guard_profile_entitlements();

create or replace function public.expire_cakto_plans()
returns integer language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare changed_count integer;
begin
  with expired_profiles as (
    select p.user_id from public.profiles p
    where p.plano_source = 'cakto'
      and p.plano_expires_at is not null
      and p.plano_expires_at <= now()
  ),
  active_orders as (
    select distinct on (o.auth_user_id) o.auth_user_id, o.plan, o.expires_at
    from public.payment_orders o
    where o.provider = 'cakto' and o.status = 'paid'
      and o.auth_user_id is not null
      and (o.expires_at is null or o.expires_at > now())
    order by o.auth_user_id,
      case o.plan when 'business' then 3 when 'pro' then 2 when 'base' then 1 else 0 end desc,
      o.paid_at desc nulls last, o.created_at desc
  )
  update public.profiles p
  set plano = coalesce(a.plan, 'gratis'),
      plano_expires_at = a.expires_at,
      plano_source = case when a.auth_user_id is null then 'expired' else 'cakto' end,
      updated_at = now()
  from expired_profiles e
  left join active_orders a on a.auth_user_id = e.user_id
  where p.user_id = e.user_id;
  get diagnostics changed_count = row_count;
  return changed_count;
end;
$$;

revoke all on function public.expire_cakto_plans() from public, anon, authenticated;
grant execute on function public.expire_cakto_plans() to postgres;

do $$
declare existing_job bigint;
begin
  select jobid into existing_job from cron.job where jobname = 'expire-cakto-plans' limit 1;
  if existing_job is not null then perform cron.unschedule(existing_job); end if;
  perform cron.schedule('expire-cakto-plans', '*/5 * * * *', 'select public.expire_cakto_plans();');
end;
$$;
