-- Web Push opt-in on the device (task 017c, Q14): register a subscription for the signed-in user,
-- moving an endpoint that another user registered on the same browser, and a durable 1-per-minute
-- limit for the "Enviar aviso de prueba" button.
--
-- Reuses the table, CHECKs (endpoint host allowlist, key lengths), trigger (user_id = auth.uid(),
-- max 10 per user) and RLS from 20261216120000_notifications.sql; nothing here weakens them.

-- ---------------------------------------------------------------------------------------------
-- 1. register_push_subscription: the endpoint is an unguessable capability URL that the push
--    service issued to one browser install, so holding it proves the device (review L1). A shared
--    device moves to whoever subscribed last: any row with this endpoint (owned by anyone) is
--    deleted and the subscription is inserted for auth.uid(). Only that one row of another user can
--    be touched; the caller never reads it and never deletes anything else.
-- ---------------------------------------------------------------------------------------------
create function public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- Formats and lengths are enforced by the table CHECKs on insert (single source of truth); here
  -- only reject missing values and oversized input before taking a lock.
  if p_endpoint is null or p_p256dh is null or p_auth is null
    or char_length(p_endpoint) > 1000 or char_length(p_p256dh) > 88 or char_length(p_auth) > 24 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  -- Two parallel registrations of the same endpoint (two users on one device) take turns, so the
  -- loser does not fail on the unique endpoint.
  perform pg_advisory_xact_lock(hashtextextended('push_endpoint:' || p_endpoint, 0));

  delete from public.push_subscriptions s where s.endpoint = p_endpoint;

  -- The before-insert trigger forces user_id = auth.uid(), resets created_at / last_success_at and
  -- enforces the 10-per-user cap (counted after the delete above, so re-registering the same device
  -- never counts twice).
  insert into public.push_subscriptions (endpoint, p256dh, auth)
  values (p_endpoint, p_p256dh, p_auth)
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Test-notification rate limit: 1 per minute per user, durable (serverless instances share no
--    memory). One row per user; the claim is a single atomic upsert, so two parallel clicks cannot
--    both pass. last_success_at is not used for this: users cannot write it and failed sends would
--    not count.
-- ---------------------------------------------------------------------------------------------
create table private.push_test_sends (
  user_id uuid primary key references auth.users (id) on delete cascade,
  last_sent_at timestamptz not null
);

revoke all on private.push_test_sends from public, anon, authenticated, service_role;
alter table private.push_test_sends enable row level security;

-- true when the caller may send a test notification now (and records the send), false when the
-- previous one was less than a minute ago.
create function public.claim_push_test_send()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_claimed boolean;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  insert into private.push_test_sends as t (user_id, last_sent_at)
  values (v_uid, now())
  on conflict (user_id) do update set last_sent_at = excluded.last_sent_at
    where t.last_sent_at <= now() - interval '1 minute'
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end;
$$;

-- Signed-in users only. Revoked from anon explicitly: Supabase default privileges grant EXECUTE on
-- new public functions, and anon may call only the notifications_* job functions (017b test).
revoke execute on function
  public.register_push_subscription(text, text, text),
  public.claim_push_test_send()
from public, anon, authenticated, service_role;

grant execute on function
  public.register_push_subscription(text, text, text),
  public.claim_push_test_send()
to authenticated;
