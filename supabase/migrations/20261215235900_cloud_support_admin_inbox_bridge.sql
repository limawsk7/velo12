-- Cloud Suporte -> Admin inbox bridge.
-- This project stores AI chat messages/escalations separately from the CRM inbox.
-- These objects make both screens share one conversation and keep admin replies in the customer chat.

create table if not exists public.support_tickets (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 status text not null default 'open' check(status in ('open','closed')), category text not null default 'outros',
 subject text, ai_paused boolean not null default false, needs_human boolean not null default false,
 needs_human_reason text, needs_human_at timestamptz, admin_last_seen_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.support_tickets add column if not exists category text not null default 'outros',
 add column if not exists subject text, add column if not exists ai_paused boolean not null default false,
 add column if not exists needs_human boolean not null default false, add column if not exists needs_human_reason text,
 add column if not exists needs_human_at timestamptz, add column if not exists admin_last_seen_at timestamptz;

create table if not exists public.support_messages (
 id uuid primary key default gen_random_uuid(), ticket_id uuid not null references public.support_tickets(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade, message text not null,
 sender text not null check(sender in ('user','admin','ai')), internal boolean not null default false,
 attachment_url text, source_ai_message_id uuid unique references public.support_ai_messages(id) on delete set null,
 created_at timestamptz not null default now()
);
alter table public.support_messages add column if not exists internal boolean not null default false,
 add column if not exists attachment_url text,
 add column if not exists source_ai_message_id uuid unique references public.support_ai_messages(id) on delete set null;

create table if not exists public.support_ai_ticket_links (
 id uuid primary key default gen_random_uuid(),
 escalation_id uuid not null unique references public.support_escalations(id) on delete cascade,
 ticket_id uuid not null unique references public.support_tickets(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 created_at timestamptz not null default now()
);
create index if not exists support_tickets_updated_at_idx on public.support_tickets(updated_at desc);
create index if not exists support_tickets_status_updated_idx on public.support_tickets(status,updated_at desc);
create index if not exists support_tickets_user_id_idx on public.support_tickets(user_id);
create index if not exists support_messages_ticket_created_idx on public.support_messages(ticket_id,created_at);
create index if not exists support_ai_ticket_links_user_idx on public.support_ai_ticket_links(user_id,created_at desc);

create or replace function public.current_user_is_fornece_admin()
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.profiles p where p.user_id=auth.uid() and p.is_admin=true)
$$;
revoke all on function public.current_user_is_fornece_admin() from public,anon;
grant execute on function public.current_user_is_fornece_admin() to authenticated;

alter table public.support_tickets enable row level security;
alter table public.support_messages enable row level security;
alter table public.support_ai_messages enable row level security;
alter table public.support_escalations enable row level security;
alter table public.support_ai_ticket_links enable row level security;

drop policy if exists support_tickets_select_owner_or_admin on public.support_tickets;
create policy support_tickets_select_owner_or_admin on public.support_tickets for select to authenticated
using(user_id=auth.uid() or public.current_user_is_fornece_admin());
drop policy if exists support_tickets_insert_owner on public.support_tickets;
create policy support_tickets_insert_owner on public.support_tickets for insert to authenticated with check(user_id=auth.uid());
drop policy if exists support_tickets_update_owner_or_admin on public.support_tickets;
create policy support_tickets_update_owner_or_admin on public.support_tickets for update to authenticated
using(user_id=auth.uid() or public.current_user_is_fornece_admin())
with check(user_id=auth.uid() or public.current_user_is_fornece_admin());

drop policy if exists support_messages_select_owner_or_admin on public.support_messages;
create policy support_messages_select_owner_or_admin on public.support_messages for select to authenticated
using(public.current_user_is_fornece_admin() or
 (not coalesce(internal,false) and exists(select 1 from public.support_tickets t where t.id=ticket_id and t.user_id=auth.uid())));
drop policy if exists support_messages_insert_owner_or_admin on public.support_messages;
create policy support_messages_insert_owner_or_admin on public.support_messages for insert to authenticated
with check(
 (sender='admin' and user_id=auth.uid() and public.current_user_is_fornece_admin())
 or (sender in ('user','ai') and user_id=auth.uid() and not coalesce(internal,false)
     and exists(select 1 from public.support_tickets t where t.id=ticket_id and t.user_id=auth.uid() and t.status='open'))
);
drop policy if exists support_ai_messages_admin_select on public.support_ai_messages;
create policy support_ai_messages_admin_select on public.support_ai_messages for select to authenticated
using(public.current_user_is_fornece_admin());
grant select,update on public.support_ai_messages to authenticated;
grant select,insert,update on public.support_tickets to authenticated;
grant select,insert on public.support_messages to authenticated;
grant all on public.support_ai_ticket_links to service_role;
revoke all on public.support_ai_ticket_links from anon,authenticated;

drop policy if exists support_escalations_admin_select on public.support_escalations;
create policy support_escalations_admin_select on public.support_escalations for select to authenticated
using(public.current_user_is_fornece_admin());
grant select on public.support_escalations to authenticated;

create or replace function public.support_ticket_touch_after_message()
returns trigger language plpgsql security definer set search_path=public as $$
begin update public.support_tickets set updated_at=now() where id=new.ticket_id; return new; end $$;
drop trigger if exists support_ticket_touch_after_message on public.support_messages;
create trigger support_ticket_touch_after_message after insert on public.support_messages
for each row execute function public.support_ticket_touch_after_message();

create or replace function public.sync_support_escalation_to_ticket()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_ticket_id uuid; v_reason text;
begin
 select ticket_id into v_ticket_id from public.support_ai_ticket_links where escalation_id=new.id;
 v_reason:=coalesce(nullif(new.reason,''),'atendimento humano');
 if v_ticket_id is null then
  insert into public.support_tickets(user_id,status,category,subject,needs_human,needs_human_reason,needs_human_at)
  values(new.user_id,'open','outros',left(coalesce(nullif(new.summary,''),v_reason),180),true,v_reason,new.created_at)
  returning id into v_ticket_id;
  insert into public.support_ai_ticket_links(escalation_id,ticket_id,user_id) values(new.id,v_ticket_id,new.user_id)
  on conflict(escalation_id) do nothing;
 else
  update public.support_tickets set status=case when new.status='resolvido' then 'closed' else 'open' end,
   needs_human=(new.status<>'resolvido'),needs_human_reason=v_reason,
   subject=left(coalesce(nullif(new.summary,''),v_reason),180),updated_at=now() where id=v_ticket_id;
 end if;
 insert into public.support_messages(ticket_id,user_id,message,sender,created_at,source_ai_message_id)
 select v_ticket_id,m.user_id,m.content,case when m.role='user' then 'user' else 'ai' end,m.created_at,m.id
 from public.support_ai_messages m where m.user_id=new.user_id and m.archived=false and m.role in ('user','assistant')
 on conflict(source_ai_message_id) do nothing;
 return new;
end $$;
drop trigger if exists support_escalation_to_admin_ticket on public.support_escalations;
create trigger support_escalation_to_admin_ticket after insert or update of status,reason,summary on public.support_escalations
for each row execute function public.sync_support_escalation_to_ticket();

create or replace function public.mirror_cloud_support_message_to_ticket()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_ticket_id uuid;
begin
 if new.role not in ('user','assistant') or new.archived then return new; end if;
 select ticket_id into v_ticket_id from public.support_ai_ticket_links where user_id=new.user_id order by created_at desc limit 1;
 if v_ticket_id is null then return new; end if;
 insert into public.support_messages(ticket_id,user_id,message,sender,created_at,source_ai_message_id)
 values(v_ticket_id,new.user_id,new.content,case when new.role='user' then 'user' else 'ai' end,new.created_at,new.id)
 on conflict(source_ai_message_id) do nothing;
 return new;
end $$;
drop trigger if exists cloud_support_message_to_ticket on public.support_ai_messages;
create trigger cloud_support_message_to_ticket after insert on public.support_ai_messages
for each row execute function public.mirror_cloud_support_message_to_ticket();

create or replace function public.mirror_admin_ticket_reply_to_cloud_chat()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_user_id uuid; v_escalation_id uuid;
begin
 if new.sender<>'admin' or coalesce(new.internal,false) then return new; end if;
 select user_id,escalation_id into v_user_id,v_escalation_id from public.support_ai_ticket_links where ticket_id=new.ticket_id limit 1;
 if v_user_id is null then return new; end if;
 insert into public.support_ai_messages(user_id,role,content) values(v_user_id,'admin',new.message);
 update public.support_escalations set status='em_atendimento',assigned_admin=auth.uid(),updated_at=now()
 where id=v_escalation_id and status<>'resolvido';
 return new;
end $$;
drop trigger if exists admin_ticket_reply_to_cloud_chat on public.support_messages;
create trigger admin_ticket_reply_to_cloud_chat after insert on public.support_messages
for each row execute function public.mirror_admin_ticket_reply_to_cloud_chat();

create or replace function public.admin_mark_support_ticket_seen(p_ticket_id uuid)
returns timestamptz language plpgsql security definer set search_path=public as $$
declare v_now timestamptz:=now();
begin
 if not public.current_user_is_fornece_admin() then raise exception 'not authorized' using errcode='42501'; end if;
 update public.support_tickets set admin_last_seen_at=v_now where id=p_ticket_id; return v_now;
end $$;
revoke all on function public.admin_mark_support_ticket_seen(uuid) from public,anon;
grant execute on function public.admin_mark_support_ticket_seen(uuid) to authenticated;

create or replace function public.admin_support_tickets_page(
 p_search text default null,p_status text default 'open',p_view text default 'all',
 p_date text default 'all',p_limit int default 50,p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v_term text:=nullif(btrim(coalesce(p_search,'')),''); v_since timestamptz; v jsonb;
begin
 if not public.current_user_is_fornece_admin() then raise exception 'not authorized' using errcode='42501'; end if;
 v_since:=case p_date when 'today' then date_trunc('day',now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'
 when '7d' then now()-interval '7 days' when '30d' then now()-interval '30 days' else null end;
 with base as (
  select t.* from public.support_tickets t where (v_term is not null or t.status<>'closed')
  union select t.* from (select * from public.support_tickets where status='closed' and v_term is null order by updated_at desc limit 50) t
  union select t.* from public.support_tickets t where v_term is null and t.status='closed' and t.updated_at>now()-interval '90 days'
   and exists(select 1 from public.support_messages sm where sm.ticket_id=t.id and sm.sender='user' and not coalesce(sm.internal,false)
    and (t.admin_last_seen_at is null or sm.created_at>t.admin_last_seen_at))
 ), enriched as (
  select b.*,p.display_name,p.email,p.avatar_url,lm.message as last_message,lm.sender as last_message_sender,lm.created_at as last_message_at,
   st.message_count,st.has_admin_reply,
   exists(select 1 from public.support_messages unread where unread.ticket_id=b.id and unread.sender='user' and not coalesce(unread.internal,false)
    and (b.admin_last_seen_at is null or unread.created_at>b.admin_last_seen_at)) as unread,
   (select count(*) from public.support_tickets old where old.user_id=b.user_id and old.id<>b.id) as previous_ticket_count
  from base b left join public.profiles p on p.user_id=b.user_id
  left join lateral(select sm.message,sm.sender,sm.created_at from public.support_messages sm where sm.ticket_id=b.id and not coalesce(sm.internal,false) and sm.sender<>'ai'
   order by sm.created_at desc limit 1) lm on true
  left join lateral(select count(*)::int as message_count,bool_or(sm.sender='admin') as has_admin_reply from public.support_messages sm
   where sm.ticket_id=b.id and not coalesce(sm.internal,false)) st on true
 ), filtered as (
  select e.*,coalesce(e.last_message_at,e.updated_at,e.created_at) as activity_at from enriched e
  where (p_status='all' or e.status=p_status or (e.unread and p_status='open'))
   and (v_since is null or coalesce(e.last_message_at,e.updated_at,e.created_at)>=v_since)
   and (v_term is null or concat_ws(' ',e.display_name,e.email,e.subject,e.last_message,e.category) ilike '%'||v_term||'%')
 ), viewed as (
  select f.* from filtered f where p_view='all' or (p_view='new' and f.last_message_sender='user')
   or (p_view='in_progress' and f.last_message_sender is distinct from 'user' and coalesce(f.has_admin_reply,false))
   or (p_view='human' and f.needs_human)
 )
 select jsonb_build_object('total',(select count(*) from viewed),'open_count',(select count(*) from public.support_tickets where status='open'),
  'counts',(select jsonb_build_object('all',count(*),'new',count(*) filter(where last_message_sender='user'),
   'in_progress',count(*) filter(where last_message_sender is distinct from 'user' and coalesce(has_admin_reply,false)),
   'human',count(*) filter(where needs_human)) from filtered),
  'rows',coalesce((select jsonb_agg(to_jsonb(r) order by r.activity_at desc) from(
   select id,user_id,status,category,subject,created_at,updated_at,ai_paused,needs_human,needs_human_reason,admin_last_seen_at,unread,
    display_name,email,avatar_url,left(last_message,2000) as last_message,last_message_sender,last_message_at,message_count,
    coalesce(has_admin_reply,false) as has_admin_reply,previous_ticket_count,activity_at from viewed
   order by activity_at desc limit greatest(1,least(p_limit,200)) offset greatest(p_offset,0)
  ) r),'[]'::jsonb)) into v;
 return v;
end $$;
revoke all on function public.admin_support_tickets_page(text,text,text,text,int,int) from public,anon;
grant execute on function public.admin_support_tickets_page(text,text,text,text,int,int) to authenticated;

do $$
begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime') then
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='support_tickets') then alter publication supabase_realtime add table public.support_tickets; end if;
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='support_messages') then alter publication supabase_realtime add table public.support_messages; end if;
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='support_ai_messages') then alter publication supabase_realtime add table public.support_ai_messages; end if;
 end if;
end $$;

-- Backfill unresolved escalations already stored.
update public.support_escalations set status=status,updated_at=now() where status<>'resolvido';
