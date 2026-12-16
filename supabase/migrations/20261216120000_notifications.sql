-- Maintenance notifications, database part (task 017b): push subscriptions, the send log and the
-- functions the daily job calls (D1 = B, Q10: Supabase API + job secret).
--
-- The job has no user session. It calls the `public.notifications_*` functions with the publishable
-- key (role `anon`) and passes a 256-bit job secret; the database keeps only its SHA-256 hash in
-- `private.job_secrets` (not exposed by the API). Every job function checks the secret before it
-- reads or writes anything; with no hash stored, every call is denied. No secret is created here:
-- the owner stores the hash separately (017d), never in a migration.

-- ---------------------------------------------------------------------------------------------
-- Enums (values from src/domain/notifications/types.ts and task 017 §3/§3b)
-- ---------------------------------------------------------------------------------------------
create type public.notification_stage as enum ('soon', 'very_soon', 'overdue', 'stale_km');
create type public.notification_channel as enum ('push', 'email');
create type public.notification_status as enum ('pending', 'sent', 'failed', 'gave_up', 'obsolete');

-- ---------------------------------------------------------------------------------------------
-- 1. push_subscriptions: one row per user and device (used by 017c). Own rows only.
-- ---------------------------------------------------------------------------------------------
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Push service URL (SSRF guard: the job will POST to it). https only, bounded, and the host must
  -- be a known push service: fcm.googleapis.com, updates.push.services.mozilla.com,
  -- *.push.apple.com, *.notify.windows.com. The host part only allows [a-z0-9.-] and must be
  -- followed by '/', so userinfo (user:pw@), ports, IP literals, localhost and look-alike hosts
  -- (web.push.apple.com.evil.example) are rejected. Inline CHECK (not a helper) so inserting users
  -- need no EXECUTE on a private function.
  -- Unique globally (L1, kept for 017c): a browser install has one endpoint; 017c decides how a
  -- re-subscription that already exists under another user is handled.
  endpoint text not null unique
    check (char_length(endpoint) between 12 and 1000 and endpoint ~ ('^https://('
      || 'fcm\.googleapis\.com'
      || '|updates\.push\.services\.mozilla\.com'
      || '|([a-z0-9-]+\.)+push\.apple\.com'
      || '|([a-z0-9-]+\.)+notify\.windows\.com'
      || ')/[^[:space:]]*$')),
  -- Base64url keys from PushSubscription.getKey(): uncompressed P-256 point (65 bytes = 87 chars,
  -- optional '=' padding) and the 16-byte auth secret (22 chars, optional '==' padding).
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}=?$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}(==)?$'),
  created_at timestamptz not null default now(),
  last_success_at timestamptz
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Max subscriptions per user: one account cannot grow the table without limit.
create function private.push_subscriptions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_count integer;
begin
  -- user_id is never taken from the client (it has no INSERT grant anyway).
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  new.user_id := v_uid;
  new.created_at := now();
  new.last_success_at := null;

  -- Serialize inserts of the same user so two parallel requests cannot both pass the count.
  perform pg_advisory_xact_lock(hashtextextended('push_subscriptions:' || v_uid::text, 0));

  -- Runs as the caller: RLS limits the count to the caller's own rows, which is what we want.
  select count(*) into v_count from public.push_subscriptions s where s.user_id = v_uid;
  if v_count >= 10 then
    raise exception 'push_subscription_limit_reached' using errcode = 'P0001', detail = 'limit=10';
  end if;

  return new;
end;
$$;

revoke execute on function private.push_subscriptions_before_insert() from public;

create trigger push_subscriptions_before_insert
before insert on public.push_subscriptions
for each row execute function private.push_subscriptions_before_insert();

-- Deny by default (Supabase default privileges give anon/authenticated some table rights), then
-- grant exactly: read and delete own rows, insert the three device fields. No update: a changed
-- subscription is delete + insert.
revoke all on public.push_subscriptions from public, anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (endpoint, p256dh, auth) on public.push_subscriptions to authenticated;

alter table public.push_subscriptions enable row level security;

create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
create policy push_subscriptions_insert on public.push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy push_subscriptions_delete on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- 2. notification_log: send log and idempotency key (task 017 §3, Q7, Q12). Job-only.
-- ---------------------------------------------------------------------------------------------
create table public.notification_log (
  id uuid primary key default gen_random_uuid(),
  -- Recipient (Q12). The key stays (subject_id, stage, cycle_key) until shared accounts exist.
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Rule id for rule stages, vehicle id for stale_km (Q7). Polymorphic, so no FK.
  subject_id uuid not null,
  stage public.notification_stage not null,
  -- Last service id or 'none' (rules), latest reading date (stale_km).
  cycle_key text not null check (cycle_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  channel public.notification_channel not null,
  status public.notification_status not null default 'pending',
  -- Send attempts started (the first one at reservation). Max 3 (§3b).
  attempts smallint not null default 1 check (attempts between 0 and 3),
  -- failed: when the next retry is due. pending: lease end; after it the row counts as stale
  -- (the process died between reserving and sending) and may be claimed again.
  next_attempt_at timestamptz,
  -- Short error code only, never a payload, endpoint or address.
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint notification_log_key unique (subject_id, stage, cycle_key),
  check ((status = 'sent') = (sent_at is not null)),
  check (status not in ('pending', 'failed') or next_attempt_at is not null)
);

create index notification_log_retry_idx on public.notification_log (next_attempt_at)
  where status in ('pending', 'failed');
create index notification_log_created_idx on public.notification_log (created_at);
create index notification_log_user_idx on public.notification_log (user_id);

-- Users never read or write the log: RLS on, no policies, no grants.
revoke all on public.notification_log from public, anon, authenticated;
alter table public.notification_log enable row level security;

-- ---------------------------------------------------------------------------------------------
-- 3. Job secret (Q10). Only hashes are stored; the table is empty after this migration.
-- The secret must be random and at least 32 characters, e.g. `openssl rand -base64 32`; never a
-- word or a reused password. Store it with its hash computed locally, so the plaintext never goes
-- through SQL:  insert into private.job_secrets (secret_hash) values (decode('<sha256 hex>', 'hex'));
-- Rotation: insert the new hash, deploy the new secret to the job, then delete the old hash
-- (several hashes may be valid at once during the switch).
-- ---------------------------------------------------------------------------------------------
create table private.job_secrets (
  secret_hash bytea primary key check (octet_length(secret_hash) = 32),
  created_at timestamptz not null default now()
);

revoke all on private.job_secrets from public, anon, authenticated, service_role;
alter table private.job_secrets enable row level security;

-- Raises "denied" unless p_secret hashes to a stored hash. Called first by every job function.
-- Comparing SHA-256 digests (not the secret) means timing reveals nothing useful about the secret.
create function private.assert_job_secret(p_secret text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_secret is null
    or char_length(p_secret) not between 32 and 256
    or not exists (
      select 1 from private.job_secrets j
      where j.secret_hash = extensions.digest(convert_to(p_secret, 'UTF8'), 'sha256')
    ) then
    raise exception 'denied' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function private.assert_job_secret(text) from public, anon, authenticated, service_role;

-- Shared input check for the job functions (raised after the secret check).
create function private.notifications_invalid(p_field text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'invalid_input' using errcode = '22023', detail = p_field;
end;
$$;

revoke execute on function private.notifications_invalid(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. Job functions: public (the only schema the API exposes), prefix notifications_, definer,
--    search_path = '', secret first, EXECUTE for anon only (see the grants at the end).
--    All are VOLATILE (even the read-only ones): PostgREST then accepts them only by POST, so the
--    secret is never sent in a GET query string (which could end up in access logs).
-- ---------------------------------------------------------------------------------------------

-- Stage inputs for vehicles of users with at least one push subscription, paged by vehicle id
-- (p_limit = 1–100 vehicles per page; a vehicle's member rows are never split across pages).
-- One row per (vehicle, subscribed member). Archived vehicles/rules and voided services are
-- excluded. Never returns plate, brand, notes, cost, workshop or email.
-- readings: last 90 days (newest first, at most 500) plus the oldest and newest active readings
-- (the same inputs as the app's due view: window + history bounds), as [{date, km}].
create function public.notifications_due_inputs(p_secret text, p_limit integer, p_after uuid default null)
returns table (
  user_id uuid,
  vehicle_id uuid,
  vehicle_alias text,
  rules jsonb,
  readings jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  -- At most 100 vehicles per page: each row can carry up to ~500 readings.
  if p_limit is null or p_limit not between 1 and 100 then
    perform private.notifications_invalid('p_limit');
  end if;

  return query
  with page as (
    select v.id, v.account_id, v.alias
    from public.vehicles v
    where v.archived_at is null
      and (p_after is null or v.id > p_after)
      and exists (
        select 1
        from public.account_members m
        join public.push_subscriptions ps on ps.user_id = m.user_id
        where m.account_id = v.account_id
      )
    order by v.id
    limit p_limit
  )
  select
    m.user_id,
    p.id,
    p.alias,
    coalesce((
      select jsonb_agg(jsonb_build_object(
          'rule_id', r.id,
          'type_name', t.name_es,
          'kind', t.kind,
          'interval_km', r.interval_km,
          'interval_months', r.interval_months,
          'baseline', (
            select jsonb_build_object(
              'service_id', s.id,
              'service_date', s.service_date,
              'km', s.km,
              'expires_on', s.expires_on,
              'is_approximate', s.is_approximate)
            from public.service_records s
            where s.vehicle_id = r.vehicle_id
              and s.maintenance_type_id = r.maintenance_type_id
              and s.voided_at is null
            order by s.service_date desc, s.created_at desc, s.id desc
            limit 1)
        ) order by r.created_at, r.id)
      from public.maintenance_rules r
      join public.maintenance_types t on t.id = r.maintenance_type_id
      where r.vehicle_id = p.id and r.archived_at is null
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object('date', x.reading_date, 'km', x.km)
          order by x.reading_date desc, x.km desc)
      from (
        (select o.reading_date, o.km
         from public.odometer_readings o
         where o.vehicle_id = p.id and o.deleted_at is null
           and o.reading_date >= private.today_bogota() - 90
         order by o.reading_date desc, o.km desc
         limit 500)
        union
        (select o.reading_date, o.km
         from public.odometer_readings o
         where o.vehicle_id = p.id and o.deleted_at is null
         order by o.reading_date desc, o.km desc
         limit 1)
        union
        (select o.reading_date, o.km
         from public.odometer_readings o
         where o.vehicle_id = p.id and o.deleted_at is null
         order by o.reading_date asc, o.km asc
         limit 1)
      ) x
    ), '[]'::jsonb)
  from page p
  join public.account_members m on m.account_id = p.account_id
  where exists (select 1 from public.push_subscriptions ps where ps.user_id = m.user_id)
  order by p.id, m.user_id;
end;
$$;

-- Reserves the log row for a notification: the id when it is new, null when it was already handled
-- (task 017 §3). The subject must belong to an account the recipient is a member of.
create function public.notifications_reserve(
  p_secret text,
  p_user_id uuid,
  p_subject_id uuid,
  p_stage text,
  p_cycle_key text,
  p_channel text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.assert_job_secret(p_secret);
  if p_user_id is null then perform private.notifications_invalid('p_user_id'); end if;
  if p_subject_id is null then perform private.notifications_invalid('p_subject_id'); end if;
  if p_stage is null or p_stage not in ('soon', 'very_soon', 'overdue', 'stale_km') then
    perform private.notifications_invalid('p_stage');
  end if;
  if p_cycle_key is null or p_cycle_key !~ '^[A-Za-z0-9_-]{1,64}$' then
    perform private.notifications_invalid('p_cycle_key');
  end if;
  if p_channel is null or p_channel not in ('push', 'email') then
    perform private.notifications_invalid('p_channel');
  end if;

  -- Defense in depth: never log a notification for a subject outside the recipient's accounts.
  if p_stage = 'stale_km' then
    if not exists (
      select 1 from public.vehicles v
      join public.account_members m on m.account_id = v.account_id
      where v.id = p_subject_id and m.user_id = p_user_id
    ) then
      perform private.notifications_invalid('p_subject_id');
    end if;
  elsif not exists (
    select 1 from public.maintenance_rules r
    join public.account_members m on m.account_id = r.account_id
    where r.id = p_subject_id and m.user_id = p_user_id
  ) then
    perform private.notifications_invalid('p_subject_id');
  end if;

  insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel, status, attempts, next_attempt_at)
  values (p_user_id, p_subject_id, p_stage::public.notification_stage, p_cycle_key,
    p_channel::public.notification_channel, 'pending', 1, now() + interval '15 minutes')
  on conflict on constraint notification_log_key do nothing
  returning id into v_id;

  return v_id;
end;
$$;

-- Claims rows to retry (§3b): failed and due, plus pending whose 15-minute lease expired (the
-- process died). FOR UPDATE SKIP LOCKED: a concurrent run never takes the same row. A claimed row
-- becomes pending again with a new lease and one more attempt. Stale pending rows that already used
-- their 3 attempts are given up instead.
create function public.notifications_claim_retries(p_secret text, p_limit integer)
returns table (
  id uuid,
  user_id uuid,
  subject_id uuid,
  stage public.notification_stage,
  cycle_key text,
  channel public.notification_channel,
  attempts smallint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_limit is null or p_limit not between 1 and 500 then
    perform private.notifications_invalid('p_limit');
  end if;

  update public.notification_log l
  set status = 'gave_up', next_attempt_at = null, last_error_code = 'lease_expired'
  where l.id in (
    select x.id from public.notification_log x
    where x.status = 'pending' and x.attempts >= 3 and x.next_attempt_at <= now()
    for update skip locked
  );

  return query
  update public.notification_log l
  set status = 'pending', attempts = l.attempts + 1, next_attempt_at = now() + interval '15 minutes'
  where l.id in (
    select x.id from public.notification_log x
    where x.status in ('failed', 'pending') and x.attempts < 3 and x.next_attempt_at <= now()
    order by x.next_attempt_at, x.id
    limit p_limit
    for update skip locked
  )
  returning l.id, l.user_id, l.subject_id, l.stage, l.cycle_key, l.channel, l.attempts;
end;
$$;

-- The marks only move a row out of `pending` (the row being sent); otherwise they change nothing
-- and return false (late or duplicate call).
create function public.notifications_mark_sent(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_id is null then perform private.notifications_invalid('p_id'); end if;

  update public.notification_log l
  set status = 'sent', sent_at = now(), next_attempt_at = null, last_error_code = null
  where l.id = p_id and l.status = 'pending';
  return found;
end;
$$;

-- Failed send: retry on the next daily run, or give up when the error is permanent or this was the
-- 3rd attempt. 20 hours (not 24) so the next 09:00 run finds the row due even if this run was late.
-- p_code must match ^[a-z0-9_]{1,40}$; anything else raises invalid_input and the row stays
-- pending (claimed again when its lease expires). 017d must normalize provider errors to such codes
-- (e.g. http_410, timeout) and never pass a raw message, URL or payload.
create function public.notifications_mark_failed(p_secret text, p_id uuid, p_code text, p_permanent boolean)
returns public.notification_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.notification_status;
begin
  perform private.assert_job_secret(p_secret);
  if p_id is null then perform private.notifications_invalid('p_id'); end if;
  if p_code is null or p_code !~ '^[a-z0-9_]{1,40}$' then perform private.notifications_invalid('p_code'); end if;
  if p_permanent is null then perform private.notifications_invalid('p_permanent'); end if;

  update public.notification_log l
  set status = case when p_permanent or l.attempts >= 3 then 'gave_up' else 'failed' end::public.notification_status,
      next_attempt_at = case when p_permanent or l.attempts >= 3 then null else now() + interval '20 hours' end,
      last_error_code = p_code
  where l.id = p_id and l.status = 'pending'
  returning l.status into v_status;
  return v_status;
end;
$$;

-- A service was registered since the reservation (cycle no longer current): do not send.
create function public.notifications_mark_obsolete(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_id is null then perform private.notifications_invalid('p_id'); end if;

  update public.notification_log l
  set status = 'obsolete', next_attempt_at = null
  where l.id = p_id and l.status = 'pending';
  return found;
end;
$$;

-- Push targets of the given users (1–500 ids).
create function public.notifications_subscriptions_for(p_secret text, p_user_ids uuid[])
returns table (id uuid, user_id uuid, endpoint text, p256dh text, auth text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_user_ids is null or cardinality(p_user_ids) not between 1 and 500 then
    perform private.notifications_invalid('p_user_ids');
  end if;

  return query
  select s.id, s.user_id, s.endpoint, s.p256dh, s.auth
  from public.push_subscriptions s
  where s.user_id = any (p_user_ids)
  order by s.user_id, s.created_at, s.id;
end;
$$;

-- Push service answered 404/410: the subscription is gone.
create function public.notifications_delete_subscription(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_id is null then perform private.notifications_invalid('p_id'); end if;

  delete from public.push_subscriptions s where s.id = p_id;
  return found;
end;
$$;

create function public.notifications_touch_subscription(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_job_secret(p_secret);
  if p_id is null then perform private.notifications_invalid('p_id'); end if;

  update public.push_subscriptions s set last_success_at = now() where s.id = p_id;
  return found;
end;
$$;

-- Retention (Q11): finished rows (sent, gave_up, obsolete) are kept 12 months. Rows still pending
-- or failed are never purged here: they are still part of the retry flow.
create function public.notifications_purge_old_log(p_secret text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.assert_job_secret(p_secret);

  delete from public.notification_log l
  where l.created_at < now() - interval '12 months'
    and l.status in ('sent', 'gave_up', 'obsolete');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- EXECUTE for anon only (the job calls with the publishable key + job secret). Revoked from
-- authenticated explicitly: Supabase default privileges may grant it on new public functions.
revoke execute on function
  public.notifications_due_inputs(text, integer, uuid),
  public.notifications_reserve(text, uuid, uuid, text, text, text),
  public.notifications_claim_retries(text, integer),
  public.notifications_mark_sent(text, uuid),
  public.notifications_mark_failed(text, uuid, text, boolean),
  public.notifications_mark_obsolete(text, uuid),
  public.notifications_subscriptions_for(text, uuid[]),
  public.notifications_delete_subscription(text, uuid),
  public.notifications_touch_subscription(text, uuid),
  public.notifications_purge_old_log(text)
from public, anon, authenticated, service_role;

grant execute on function
  public.notifications_due_inputs(text, integer, uuid),
  public.notifications_reserve(text, uuid, uuid, text, text, text),
  public.notifications_claim_retries(text, integer),
  public.notifications_mark_sent(text, uuid),
  public.notifications_mark_failed(text, uuid, text, boolean),
  public.notifications_mark_obsolete(text, uuid),
  public.notifications_subscriptions_for(text, uuid[]),
  public.notifications_delete_subscription(text, uuid),
  public.notifications_touch_subscription(text, uuid),
  public.notifications_purge_old_log(text)
to anon;
