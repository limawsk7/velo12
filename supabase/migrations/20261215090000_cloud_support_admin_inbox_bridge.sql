-- Bridge Cloud Suporte AI conversations into the main Fornece Admin support inbox.
create table if not exists public.support_ai_ticket_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ticket_id uuid not null unique references public.support_tickets(id) on delete cascade,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists support_ai_ticket_links_user_active_idx
  on public.support_ai_ticket_links(user_id, created_at desc) where archived = false;

alter table public.support_ai_ticket_links enable row level security;
revoke all on public.support_ai_ticket_links from anon, authenticated;
grant all on public.support_ai_ticket_links to service_role;

-- Every AI-chat user/assistant message is copied into the regular ticket timeline.
create or replace function public.mirror_ai_support_message_to_ticket()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_ticket_id uuid; v_sender text;
begin
  if new.role not in ('user','assistant') then return new; end if;
  select ticket_id into v_ticket_id
  from public.support_ai_ticket_links
  where user_id = new.user_id and archived = false
  order by created_at desc limit 1;
  if v_ticket_id is null then return new; end if;
  v_sender := case when new.role = 'user' then 'user' else 'ai' end;
  insert into public.support_messages(ticket_id,user_id,message,sender,internal)
  values (v_ticket_id,new.user_id,new.content,v_sender,false);
  update public.support_tickets set updated_at = now() where id = v_ticket_id;
  return new;
end $$;

drop trigger if exists support_ai_messages_to_ticket on public.support_ai_messages;
create trigger support_ai_messages_to_ticket
after insert on public.support_ai_messages
for each row execute function public.mirror_ai_support_message_to_ticket();

-- Admin replies sent from the main inbox are also written to the Cloud Suporte
-- conversation, so the customer sees them in the same chat.
create or replace function public.mirror_admin_ticket_reply_to_ai_chat()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_user_id uuid;
begin
  if new.sender <> 'admin' or coalesce(new.internal,false) then return new; end if;
  select user_id into v_user_id
  from public.support_ai_ticket_links where ticket_id = new.ticket_id limit 1;
  if v_user_id is null then return new; end if;
  insert into public.support_ai_messages(user_id,role,content)
  values (v_user_id,'admin',new.message);
  return new;
end $$;

drop trigger if exists support_admin_reply_to_ai_chat on public.support_messages;
create trigger support_admin_reply_to_ai_chat
after insert on public.support_messages
for each row execute function public.mirror_admin_ticket_reply_to_ai_chat();

-- Starting a fresh chat archives its previous messages; the next message gets
-- a new ticket instead of being mixed into the old conversation.
create or replace function public.archive_ai_support_ticket_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.archived = true and old.archived = false then
    update public.support_ai_ticket_links set archived = true
    where user_id = new.user_id and archived = false;
  end if;
  return new;
end $$;

drop trigger if exists support_ai_archive_ticket_link on public.support_ai_messages;
create trigger support_ai_archive_ticket_link
after update of archived on public.support_ai_messages
for each row execute function public.archive_ai_support_ticket_link();
