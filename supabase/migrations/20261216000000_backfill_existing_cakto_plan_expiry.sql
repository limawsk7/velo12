with chosen_cakto_order as (
  select distinct on (o.auth_user_id)
    o.auth_user_id, o.plan, o.expires_at
  from public.payment_orders o
  where o.provider = 'cakto'
    and o.status = 'paid'
    and o.auth_user_id is not null
    and (o.expires_at is null or o.expires_at > now())
  order by o.auth_user_id,
    case o.plan when 'business' then 3 when 'pro' then 2 when 'base' then 1 else 0 end desc,
    o.paid_at desc nulls last, o.created_at desc
)
update public.profiles p
set plano_source = 'cakto',
    plano_expires_at = c.expires_at,
    updated_at = now()
from chosen_cakto_order c
where p.user_id = c.auth_user_id
  and p.plano = c.plan
  and p.plano_source = 'admin';