create or replace function public.admin_support_customer_context(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_profile public.profiles%rowtype;
  v_email text;
  v_created_at timestamptz;
  v_session public.user_sessions%rowtype;
  v_payment public.payment_orders%rowtype;
  v_plan text;
  v_status text;
begin
  if auth.uid() is null or not public.current_user_is_fornece_admin() then
    raise exception 'not authorized' using errcode='42501';
  end if;
  select * into v_profile from public.profiles where user_id=p_user_id limit 1;
  select email, created_at into v_email, v_created_at from auth.users where id=p_user_id;
  select * into v_session from public.user_sessions where user_id=p_user_id
    order by last_seen_at desc nulls last limit 1;
  select * into v_payment from public.payment_orders
    where (auth_user_id=p_user_id or lower(email)=lower(coalesce(v_email,v_profile.email)))
      and status='paid'
    order by paid_at desc nulls last, created_at desc limit 1;
  v_plan := coalesce(nullif(v_profile.plano,''),'gratis');
  v_status := case
    when lower(v_plan) in ('gratis','free','gratuito') then
      case when v_payment.id is not null then 'paid' else 'inactive' end
    else 'active'
  end;
  return jsonb_build_object(
    'name',coalesce(v_profile.display_name,v_profile.email,v_email),
    'email',coalesce(v_profile.email,v_email),'avatar_url',v_profile.avatar_url,
    'plan',v_plan,'subscription_status',v_status,
    'subscription_started_at',v_payment.paid_at,'cancel_at_period_end',false,
    'current_period_end',null,'customer_since',coalesce(v_profile.created_at,v_created_at),
    'last_seen_at',v_session.last_seen_at,
    'payment_method',coalesce(nullif(v_payment.payment_method,''),nullif(v_payment.provider,'')),
    'user_agent',v_session.user_agent,'device',v_session.device
  );
end;
$$;
revoke all on function public.admin_support_customer_context(uuid) from public, anon;
grant execute on function public.admin_support_customer_context(uuid) to authenticated;
