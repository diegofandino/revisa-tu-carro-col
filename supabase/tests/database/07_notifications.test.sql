-- Notifications DB (task 017b): job secret on every job function, push_subscriptions RLS and bounds,
-- notification_log privacy, reserve / claim_retries / marks, subscriptions and due_inputs.
-- Secrets below are obviously fake test values; the real secret never appears in the repository.
begin;
\ir helpers.psql
select plan(174);

\set secret 'fake-test-only-job-secret-not-real-000000000000'
\set wrong 'fake-test-only-wrong-secret-not-real-11111111111'

-- Calls public.<p_name>(p_secret, null, null, ...) as the current role. Every job function must
-- reject the secret before it looks at any other argument.
create function tests.call_job_fn(p_name text, p_secret text)
returns void
language plpgsql
as $$
declare
  v_nargs integer;
begin
  select p.pronargs into v_nargs
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = p_name;
  execute format('select * from public.%I($1%s)', p_name, repeat(', null', v_nargs - 1)) using p_secret;
end;
$$;
grant execute on function tests.call_job_fn(text, text) to anon, authenticated;

create view tests.job_fns as
  select p.oid, p.proname from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname like 'notifications\_%';
grant select on tests.job_fns to anon, authenticated;

-- ============================================================================================
-- 1. Catalog: every notifications_* function, privileges, definer settings
-- ============================================================================================
select is((select count(*) from tests.job_fns), 10::bigint,
  'there are 10 notifications_* functions (update the plan when adding one: each gets 5 checks)');
select is(
  (select string_agg(proname, ', ' order by proname) from tests.job_fns f
    where has_function_privilege('authenticated', f.oid, 'EXECUTE')),
  null, 'authenticated has no EXECUTE on any notifications_* function');
select is(
  (select string_agg(proname, ', ' order by proname) from tests.job_fns f
    where exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = f.oid and a.grantee = 0)),
  null, 'PUBLIC has no EXECUTE on any notifications_* function');
select is(
  (select string_agg(proname, ', ' order by proname) from tests.job_fns f
    where has_function_privilege('service_role', f.oid, 'EXECUTE')),
  null, 'service_role has no EXECUTE on any notifications_* function (least privilege)');
select is(
  (select string_agg(proname, ', ' order by proname) from tests.job_fns f
    where not has_function_privilege('anon', f.oid, 'EXECUTE')),
  null, 'anon (the job, with the secret) can EXECUTE every notifications_* function');
select is(
  (select string_agg(f.proname, ', ' order by f.proname) from tests.job_fns f join pg_proc p on p.oid = f.oid
    where not p.prosecdef or not ('search_path=""' = any (p.proconfig))
      or p.proowner <> 'postgres'::regrole),
  null, 'every notifications_* function is security definer, owned by postgres, search_path empty');
select is(
  (select string_agg(p.oid::regprocedure::text, ', ' order by p.proname) from pg_proc p
    where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE')
      and p.proname not in ('notifications_due_inputs', 'notifications_reserve', 'notifications_claim_retries',
        'notifications_mark_sent', 'notifications_mark_failed', 'notifications_mark_obsolete',
        'notifications_subscriptions_for', 'notifications_delete_subscription',
        'notifications_touch_subscription', 'notifications_purge_old_log')),
  null, 'anon can EXECUTE no public function outside the explicit allowlist of the 10 job functions');
select is(
  (select string_agg(f.proname, ', ' order by f.proname) from tests.job_fns f join pg_proc p on p.oid = f.oid
    where p.provolatile <> 'v'),
  null, 'every notifications_* function is volatile (POST only in PostgREST: the secret never goes in a GET URL)');
select ok(
  not has_function_privilege('anon', 'private.assert_job_secret(text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.assert_job_secret(text)', 'EXECUTE'),
  'nobody but the definer functions can call private.assert_job_secret');
select is((select count(*) from private.job_secrets), 0::bigint, 'the migration ships no job secret');

-- ============================================================================================
-- 2. Secret: denied with no secret configured, wrong secret, missing secret; authenticated never
-- ============================================================================================
set local role anon;
select throws_ok(format('select tests.call_job_fn(%L, %L)', proname, :'secret'), '42501', 'denied',
  proname || ': denied for anon when no secret is configured (empty table)')
from tests.job_fns order by proname;
reset role;

insert into private.job_secrets (secret_hash) values (extensions.digest(convert_to(:'secret', 'UTF8'), 'sha256'));

set local role anon;
select throws_ok(format('select tests.call_job_fn(%L, %L)', proname, :'wrong'), '42501', 'denied',
  proname || ': wrong secret denied for anon')
from tests.job_fns order by proname;
select throws_ok(format('select tests.call_job_fn(%L, null)', proname), '42501', 'denied',
  proname || ': missing secret denied for anon')
from tests.job_fns order by proname;
reset role;

select tests.create_user('sara');
select tests.create_user('tomas');
select tests.create_user('uma');
select id as sara_id from tests.users where name = 'sara' \gset
select id as tomas_id from tests.users where name = 'tomas' \gset
select id as uma_id from tests.users where name = 'uma' \gset

-- A signed-in user cannot call them at all, not even with the right secret.
select tests.authenticate_as('sara');
select throws_ok(format('select tests.call_job_fn(%L, %L)', proname, :'secret'), '42501', null,
  proname || ': a signed-in user has no EXECUTE, even with the right secret')
from tests.job_fns order by proname;
reset role;

-- The check lives in the function, not only in the grants: even the owner role is denied.
select throws_ok(format('select tests.call_job_fn(%L, %L)', proname, :'wrong'), '42501', 'denied',
  proname || ': wrong secret denied even for the postgres role')
from tests.job_fns order by proname;

set local role anon;
select throws_ok(format($$select public.notifications_purge_old_log(%L)$$, left(:'secret', 20)), '42501', 'denied',
  'a short secret is denied');
select lives_ok(format($$select public.notifications_purge_old_log(%L)$$, :'secret'),
  'anon with the right secret can call a job function');
reset role;

-- ============================================================================================
-- 3. Table privileges: notification_log and private.job_secrets unreachable for users
-- ============================================================================================
select ok(
  not has_table_privilege('anon', 'public.notification_log', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_table_privilege('authenticated', 'public.notification_log', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
  'anon and authenticated have no privilege at all on notification_log');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.notification_log'::regclass)
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notification_log'),
  'notification_log has RLS enabled and no policies');
select ok(
  not has_table_privilege('anon', 'public.push_subscriptions', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  and not has_table_privilege('authenticated', 'public.push_subscriptions', 'UPDATE, TRUNCATE, REFERENCES, TRIGGER'),
  'push_subscriptions: no anon privileges; authenticated cannot update or truncate');
select ok(
  not has_column_privilege('authenticated', 'public.push_subscriptions', 'user_id', 'INSERT')
  and not has_column_privilege('authenticated', 'public.push_subscriptions', 'last_success_at', 'INSERT'),
  'authenticated cannot insert user_id or last_success_at');

select tests.authenticate_as('sara');
select throws_ok('select * from public.notification_log', '42501', null, 'a user cannot read notification_log');
select throws_ok(
  format($$insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel)
    values (%L, gen_random_uuid(), 'soon', 'none', 'push')$$, :'sara_id'),
  '42501', null, 'a user cannot insert into notification_log');
select throws_ok('select * from private.job_secrets', '42501', null, 'a user cannot read private.job_secrets');
reset role;

set local role anon;
select throws_ok('select * from public.notification_log', '42501', null, 'anon cannot read notification_log');
select throws_ok(
  $$insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel)
    values (gen_random_uuid(), gen_random_uuid(), 'soon', 'none', 'push')$$,
  '42501', null, 'anon cannot insert into notification_log');
select throws_ok('select * from private.job_secrets', '42501', null, 'anon cannot read private.job_secrets');
select throws_ok('select * from public.push_subscriptions', '42501', null, 'anon cannot read push_subscriptions');
reset role;

-- ============================================================================================
-- 4. push_subscriptions: own rows, forced user_id, https only, bounds, max 10, cascade
-- ============================================================================================
\set p256dh 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM'
\set authkey 'tBHItJI5svbpez7KI4CCXg'

select tests.authenticate_as('sara');
select lives_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/sara-1', :'p256dh', :'authkey'),
  'a user can add a subscription for their device');
select is((select user_id from public.push_subscriptions where endpoint = 'https://web.push.apple.com/sara-1'),
  :'sara_id'::uuid, 'user_id is set to the caller by the trigger');
select throws_ok(
  format($$insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (%L, %L, %L, %L)$$,
    :'uma_id', 'https://web.push.apple.com/forged', :'p256dh', :'authkey'),
  '42501', null, 'user_id cannot be supplied (forged) by the client');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'http://web.push.apple.com/plain', :'p256dh', :'authkey'),
  '23514', null, 'an http:// endpoint is rejected');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/' || repeat('a', 1000), :'p256dh', :'authkey'),
  '23514', null, 'an endpoint longer than 1000 chars is rejected');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/bad-key', 'not base64url!', :'authkey'),
  '23514', null, 'a malformed p256dh key is rejected');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/bad-auth', :'p256dh', repeat('a', 60)),
  '23514', null, 'an over-long auth key is rejected');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/short-key', left(:'p256dh', 80), :'authkey'),
  '23514', null, 'a p256dh key of 80 chars is rejected (must be 87, optional = padding)');
-- SSRF guard (M1): only known push-service hosts, no userinfo, ports, IP literals or localhost.
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$, e, :'p256dh', :'authkey'),
  '23514', null, 'endpoint rejected: ' || e)
from unnest(array[
  'https://127.0.0.1/x',
  'https://localhost/x',
  'https://u:p@web.push.apple.com/x',
  'https://evil.example/x',
  'https://web.push.apple.com.evil.example/x',
  'https://web.push.apple.com:8443/x',
  'https://push.apple.com/x',
  'https://WEB.PUSH.APPLE.COM/x'
]) e;
reset role;

-- Realistic endpoints are accepted (as Tomas; removed right after so he stays without push).
select tests.authenticate_as('tomas');
select lives_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$, e, :'p256dh', :'authkey'),
  'endpoint accepted: ' || split_part(e, '/', 3))
from unnest(array[
  'https://web.push.apple.com/QGuQyavXutnMH9UV8hAsEb3S6yTbFbbP8Ww6IAFT1Xh4EefSWWxbdUe5BW3pqr8SvxQzWfuWTEOpYEO7tGNFbjZW4gN5pCAz0RXG-HXNfvzEZXXq1QIRY-BmhTwTGyGmTgMKp3Yie0u0t1Wv8MCTRAj3lLGMCKyEw8OPGKUngnnBvvbAX5Y',
  'https://fcm.googleapis.com/fcm/send/dXkFWcWxRP4:APA91bHr8V6Lmnkn3pQ2y0Ci3YbJXgJ3sbyRDTu1AybKOyxqNj8HJbJnVxG2XvAW8wF5X0gFJ9s1Hh6tKqCw5d0jzCMq7a3sNbLm5UvQd6eP2rTq9yS4aWbXcZ',
  'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB7Xq2f',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk-fake-test-token'
]) e;
-- L4.2: a single multi-row INSERT cannot exceed the cap either.
delete from public.push_subscriptions;
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth)
    select 'https://web.push.apple.com/tomas-' || g, %L, %L from generate_series(1, 11) g$$, :'p256dh', :'authkey'),
  'P0001', 'push_subscription_limit_reached', 'a single INSERT of 11 subscriptions is rejected');
select is((select count(*) from public.push_subscriptions), 0::bigint, 'the rejected multi-row INSERT left no rows');
reset role;

select tests.authenticate_as('sara');
select throws_ok(
  format($$update public.push_subscriptions set endpoint = %L$$, 'https://web.push.apple.com/changed'),
  '42501', null, 'subscriptions cannot be updated by users');
reset role;

-- Uma: sees only her own rows, cannot delete Sara's.
select tests.authenticate_as('uma');
select is((select count(*) from public.push_subscriptions), 0::bigint, 'another user sees none of Sara''s subscriptions');
select is(tests.rows_affected('delete from public.push_subscriptions'), 0, 'another user cannot delete Sara''s subscriptions');
insert into public.push_subscriptions (endpoint, p256dh, auth)
values ('https://web.push.apple.com/uma-1', :'p256dh', :'authkey');
select is((select count(*) from public.push_subscriptions), 1::bigint, 'a user sees exactly their own subscription');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/sara-1', :'p256dh', :'authkey'),
  '23505', null, 'an endpoint is unique');
reset role;

-- Max 10 per user.
select tests.authenticate_as('sara');
insert into public.push_subscriptions (endpoint, p256dh, auth)
select 'https://web.push.apple.com/sara-' || g, :'p256dh', :'authkey' from generate_series(2, 10) g;
select is((select count(*) from public.push_subscriptions), 10::bigint, 'ten subscriptions are allowed');
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/sara-11', :'p256dh', :'authkey'),
  'P0001', 'push_subscription_limit_reached', 'the 11th subscription is rejected');
select is(tests.rows_affected($$delete from public.push_subscriptions where endpoint = 'https://web.push.apple.com/sara-10'$$),
  1, 'a user can delete their own subscription');
reset role;

-- Without a session (no auth.uid()) nothing can be inserted.
select set_config('request.jwt.claims', '', true);
select throws_ok(
  format($$insert into public.push_subscriptions (endpoint, p256dh, auth) values (%L, %L, %L)$$,
    'https://web.push.apple.com/no-user', :'p256dh', :'authkey'),
  '42501', 'not_authenticated', 'an insert without a user session is rejected');

-- Deleting a user deletes their subscriptions.
delete from auth.users where id = :'uma_id';
select is((select count(*) from public.push_subscriptions where user_id = :'uma_id'), 0::bigint,
  'deleting the user deletes their subscriptions (cascade)');

-- ============================================================================================
-- 5. Data for the job functions
-- ============================================================================================
-- Only the users of this test have subscriptions (keeps due_inputs paging deterministic even if the
-- local DB holds dev data; rolled back at the end).
delete from public.push_subscriptions where user_id not in (select id from tests.users);
update public.account_entitlements set vehicle_limit = 3 where account_id = tests.account_of('sara');

select id as oil from public.maintenance_types where code = 'oil_change' \gset
select id as tires from public.maintenance_types where code = 'tires' \gset

select tests.authenticate_as('sara');
select tests.account_of('sara') as sara_acct \gset
select public.create_vehicle(:'sara_acct', 'car', 'Carro', 10000, p_plate => 'ABC123') as v1 \gset
select public.create_vehicle(:'sara_acct', 'motorcycle', 'Moto vieja', 500) as v2 \gset
select public.create_vehicle(:'sara_acct', 'motorcycle', 'Moto', 800) as v3 \gset
update public.vehicles set archived_at = now() where id = :'v2';
insert into public.odometer_readings (account_id, vehicle_id, reading_date, km) values
  (:'sara_acct', :'v1', private.today_bogota() - 200, 1000),
  (:'sara_acct', :'v1', private.today_bogota() - 100, 5000),
  (:'sara_acct', :'v1', private.today_bogota() - 10, 9000);
insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id, interval_km)
values (:'sara_acct', :'v1', :'oil', 5000) returning id as oil_rule \gset
insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id, interval_km)
values (:'sara_acct', :'v1', :'tires', 40000) returning id as tires_rule \gset
update public.maintenance_rules set archived_at = now() where id = :'tires_rule';
insert into public.service_records (account_id, vehicle_id, maintenance_type_id, service_date, km, cost_cop, workshop, notes)
values (:'sara_acct', :'v1', :'oil', private.today_bogota() - 20, 8000, 123456, 'TALLER-PRIVADO', 'NOTA-PRIVADA')
returning id as oil_service \gset
insert into public.service_records (account_id, vehicle_id, maintenance_type_id, service_date, km)
values (:'sara_acct', :'v1', :'oil', private.today_bogota() - 5, 9500) returning id as voided_service \gset
update public.service_records set voided_at = now(), void_reason = 'Registro equivocado' where id = :'voided_service';
reset role;

select tests.authenticate_as('tomas');
select public.create_vehicle(tests.account_of('tomas'), 'car', 'Carro de Tomas', 3000) as vt \gset
insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id, interval_km)
values (tests.account_of('tomas'), :'vt', :'oil', 5000) returning id as tomas_rule \gset
reset role;

-- ============================================================================================
-- 6. reserve
-- ============================================================================================
set local role anon;
select public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'soon', 'none', 'push') as r1 \gset
select isnt(:'r1'::uuid, null, 'reserve: the first call returns an id');
select is(public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'soon', 'none', 'push'), null,
  'reserve: the same key again returns null (already handled)');
select is(public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'soon', 'none', 'email'), null,
  'reserve: the key does not include the channel (one notification per rule stage)');
select public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'soon', :'oil_service', 'push') as r2 \gset
select ok(:'r2'::uuid is not null and :'r2'::uuid <> :'r1'::uuid, 'reserve: a different cycle_key returns a new id');
select isnt(public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'overdue', 'none', 'push'), null,
  'reserve: a different stage returns a new id');
select isnt(public.notifications_reserve(:'secret', :'sara_id', :'v1', 'stale_km', '2026-11-01', 'push'), null,
  'reserve: stale_km uses the vehicle as subject and the reading date as cycle');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'later', 'none', 'push')$$,
  :'secret', :'sara_id', :'oil_rule'), '22023', 'invalid_input', 'reserve: unknown stage rejected');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'soon', 'none', 'sms')$$,
  :'secret', :'sara_id', :'oil_rule'), '22023', 'invalid_input', 'reserve: unknown channel rejected');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'soon', %L, 'push')$$,
  :'secret', :'sara_id', :'oil_rule', repeat('x', 65)), '22023', 'invalid_input', 'reserve: cycle_key over 64 chars rejected');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'soon', 'a b', 'push')$$,
  :'secret', :'sara_id', :'oil_rule'), '22023', 'invalid_input', 'reserve: cycle_key with odd characters rejected');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'soon', 'none', 'push')$$,
  :'secret', :'sara_id', :'tomas_rule'), '22023', 'invalid_input',
  'reserve: a rule of another account cannot be logged for this user');
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'stale_km', '2026-11-01', 'push')$$,
  :'secret', :'sara_id', :'vt'), '22023', 'invalid_input',
  'reserve: a vehicle of another account cannot be logged for this user');
-- L4.4: a wrong secret with otherwise valid arguments changes nothing.
select throws_ok(format($$select public.notifications_reserve(%L, %L, %L, 'overdue', 'wrong-secret-key', 'push')$$,
  :'wrong', :'sara_id', :'oil_rule'), '42501', 'denied', 'reserve: wrong secret with valid arguments is denied');
select throws_ok(format($$select public.notifications_mark_sent(%L, %L)$$, :'wrong', :'r1'),
  '42501', 'denied', 'mark_sent: wrong secret with valid arguments is denied');
select throws_ok(format($$select public.notifications_mark_failed(%L, %L, 'timeout', true)$$, :'wrong', :'r1'),
  '42501', 'denied', 'mark_failed: wrong secret with valid arguments is denied');
reset role;
select is((select count(*) from public.notification_log where cycle_key = 'wrong-secret-key'), 0::bigint,
  'reserve with a wrong secret inserted no row');

select results_eq(
  format($$select user_id, status::text, attempts::int, next_attempt_at > now() from public.notification_log where id = %L$$, :'r1'),
  format($$values (%L::uuid, 'pending', 1, true)$$, :'sara_id'),
  'reserve: the row stores the recipient, is pending with a lease and counts the first attempt (mark_sent/mark_failed with a wrong secret changed nothing)');

-- ============================================================================================
-- 7. claim_retries
-- ============================================================================================
insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel, status, attempts, next_attempt_at, sent_at, created_at)
values
  (:'sara_id', gen_random_uuid(), 'soon', 'failed-due', 'push', 'failed', 1, now() - interval '1 hour', null, now() - interval '1 day'),
  (:'sara_id', gen_random_uuid(), 'soon', 'failed-later', 'push', 'failed', 1, now() + interval '1 hour', null, now() - interval '1 day'),
  (:'sara_id', gen_random_uuid(), 'soon', 'pending-stale', 'push', 'pending', 1, now() - interval '5 minutes', null, now() - interval '20 minutes'),
  (:'sara_id', gen_random_uuid(), 'soon', 'pending-fresh', 'push', 'pending', 1, now() + interval '10 minutes', null, now() - interval '5 minutes'),
  (:'sara_id', gen_random_uuid(), 'soon', 'sent', 'push', 'sent', 1, null, now(), now() - interval '1 day'),
  (:'sara_id', gen_random_uuid(), 'soon', 'gave-up', 'push', 'gave_up', 3, null, null, now() - interval '3 days'),
  (:'sara_id', gen_random_uuid(), 'soon', 'obsolete', 'push', 'obsolete', 1, null, null, now() - interval '1 day'),
  (:'sara_id', gen_random_uuid(), 'soon', 'pending-exhausted', 'push', 'pending', 3, now() - interval '5 minutes', null, now() - interval '3 days');

set local role anon;
select results_eq(
  format($$select cycle_key, attempts::int from public.notifications_claim_retries(%L, 500) order by cycle_key$$, :'secret'),
  $$values ('failed-due', 2), ('pending-stale', 2)$$,
  'claim_retries: picks due failed rows and stale pending rows only, counting a new attempt');
select is(
  (select count(*) from public.notifications_claim_retries(:'secret', 500)), 0::bigint,
  'claim_retries: claimed rows get a new lease, so a second claim returns nothing');
select throws_ok(format($$select * from public.notifications_claim_retries(%L, 0)$$, :'secret'),
  '22023', 'invalid_input', 'claim_retries: limit 0 rejected');
select throws_ok(format($$select * from public.notifications_claim_retries(%L, 501)$$, :'secret'),
  '22023', 'invalid_input', 'claim_retries: limit 501 rejected');
reset role;

select results_eq(
  $$select cycle_key, status::text from public.notification_log where cycle_key like 'failed-%' or cycle_key like 'pending-%'
    order by cycle_key$$,
  $$values ('failed-due', 'pending'), ('failed-later', 'failed'), ('pending-exhausted', 'gave_up'),
    ('pending-fresh', 'pending'), ('pending-stale', 'pending')$$,
  'claim_retries: claimed rows are pending again; a stale row out of attempts is given up; others unchanged');
select is((select last_error_code from public.notification_log where cycle_key = 'pending-exhausted'), 'lease_expired',
  'claim_retries: the given-up stale row records why');
select is(
  (select count(*) from public.notification_log where cycle_key in ('sent', 'gave-up', 'obsolete') and status::text = replace(cycle_key, '-', '_')),
  3::bigint, 'claim_retries: sent, gave_up and obsolete rows are untouched');

-- The limit is respected.
update public.notification_log set status = 'failed', next_attempt_at = now() - interval '1 minute'
where cycle_key in ('failed-due', 'pending-stale');
set local role anon;
select is((select count(*) from public.notifications_claim_retries(:'secret', 1)), 1::bigint,
  'claim_retries: returns at most p_limit rows');
reset role;

-- ============================================================================================
-- 8. mark_failed / mark_sent / mark_obsolete
-- ============================================================================================
select id as fail_id from public.notification_log where cycle_key = 'failed-due' \gset
update public.notification_log set status = 'pending', attempts = 2, next_attempt_at = now() + interval '15 minutes'
where id = :'fail_id';

set local role anon;
select is(public.notifications_mark_failed(:'secret', :'fail_id', 'timeout', false)::text, 'failed',
  'mark_failed: a temporary failure before the 3rd attempt stays failed');
reset role;
select results_eq(
  format($$select next_attempt_at >= now() + interval '19 hours' and next_attempt_at < now() + interval '23 hours',
    last_error_code from public.notification_log where id = %L$$, :'fail_id'),
  $$values (true, 'timeout')$$, 'mark_failed: retry due before the next daily run (20 h, < 23 h), with the error code');

update public.notification_log set next_attempt_at = now() - interval '1 second' where id = :'fail_id';
update public.notification_log set next_attempt_at = now() + interval '1 hour' where cycle_key = 'pending-stale';
set local role anon;
select is((select attempts::int from public.notifications_claim_retries(:'secret', 500) where id = :'fail_id'), 3,
  'claim_retries: the third attempt is claimed');
select is(public.notifications_mark_failed(:'secret', :'fail_id', 'http_503', false)::text, 'gave_up',
  'mark_failed: the third failure gives up');
select is(public.notifications_mark_failed(:'secret', :'fail_id', 'http_503', false), null,
  'mark_failed: a row that is not pending is not changed');

select public.notifications_reserve(:'secret', :'sara_id', :'oil_rule', 'very_soon', 'none', 'push') as perm_id \gset
select is(public.notifications_mark_failed(:'secret', :'perm_id', 'http_410', true)::text, 'gave_up',
  'mark_failed: a permanent error gives up at once');
select throws_ok(format($$select public.notifications_mark_failed(%L, %L, 'https://web.push.apple.com/x', false)$$,
  :'secret', :'r2'), '22023', 'invalid_input', 'mark_failed: only short error codes are stored (no payloads)');
reset role;
select results_eq(
  format($$select status::text, attempts::int, last_error_code from public.notification_log where id = %L$$, :'r2'),
  $$values ('pending', 1, null::text)$$, 'mark_failed: after an invalid code the row stays pending and unchanged');
set local role anon;

select is(public.notifications_mark_sent(:'secret', :'r1'), true, 'mark_sent: a pending row becomes sent');
select is(public.notifications_mark_sent(:'secret', :'r1'), false, 'mark_sent: a second call changes nothing');
select is(public.notifications_mark_obsolete(:'secret', :'r2'), true, 'mark_obsolete: a pending row becomes obsolete');
select is(public.notifications_mark_obsolete(:'secret', :'r1'), false, 'mark_obsolete: a sent row is not changed');
reset role;
select results_eq(
  format($$select status::text, sent_at is not null, next_attempt_at is null from public.notification_log where id in (%L, %L) order by status$$,
    :'r1', :'r2'),
  $$values ('obsolete', false, true), ('sent', true, true)$$,
  'marks: final rows carry sent_at only when sent and no pending retry');

-- ============================================================================================
-- 9. Subscriptions for the job
-- ============================================================================================
set local role anon;
select is(
  (select count(*) from public.notifications_subscriptions_for(:'secret', array[:'sara_id'::uuid, :'tomas_id'::uuid])),
  9::bigint, 'subscriptions_for: returns the given users'' subscriptions');
select ok(
  (select bool_and(user_id = :'sara_id'::uuid and endpoint like 'https://%')
    from public.notifications_subscriptions_for(:'secret', array[:'sara_id'::uuid])),
  'subscriptions_for: only rows of the requested users');
select throws_ok(format($$select * from public.notifications_subscriptions_for(%L, '{}'::uuid[])$$, :'secret'),
  '22023', 'invalid_input', 'subscriptions_for: empty list rejected');
select throws_ok(
  format($$select * from public.notifications_subscriptions_for(%L, array(select gen_random_uuid() from generate_series(1, 501)))$$, :'secret'),
  '22023', 'invalid_input', 'subscriptions_for: more than 500 ids rejected');
select id as sub_id from public.notifications_subscriptions_for(:'secret', array[:'sara_id'::uuid]) limit 1 \gset
select is(public.notifications_touch_subscription(:'secret', :'sub_id'), true, 'touch_subscription: updates a subscription');
reset role;
select isnt((select last_success_at from public.push_subscriptions where id = :'sub_id'), null,
  'touch_subscription: last_success_at is set');
set local role anon;
select is(public.notifications_delete_subscription(:'secret', :'sub_id'), true, 'delete_subscription: removes it (push 404/410)');
select is(public.notifications_delete_subscription(:'secret', :'sub_id'), false, 'delete_subscription: a missing id changes nothing');
reset role;

-- ============================================================================================
-- 10. due_inputs
-- ============================================================================================
set local role anon;
create temp table due on commit drop as
  select * from public.notifications_due_inputs(:'secret', 100, null);
reset role;

select results_eq(
  'select vehicle_id from due order by vehicle_id',
  format($$select unnest(array[%L::uuid, %L::uuid]) order by 1$$, :'v1', :'v3'),
  'due_inputs: active vehicles of subscribed users only (no archived vehicle, no user without push)');
select ok((select bool_and(user_id = :'sara_id'::uuid) from due), 'due_inputs: rows carry the subscribed recipient');
select is((select vehicle_alias from due where vehicle_id = :'v1'), 'Carro', 'due_inputs: returns the vehicle alias');
select results_eq(
  format($$select r ->> 'rule_id', r ->> 'type_name', r ->> 'kind', (r ->> 'interval_km')::int
    from due, jsonb_array_elements(rules) r where vehicle_id = %L$$, :'v1'),
  format($$values (%L, 'Cambio de aceite', 'mechanical', 5000)$$, :'oil_rule'),
  'due_inputs: only active rules, with type name, kind and intervals');
select is(
  (select rules -> 0 -> 'baseline' from due where vehicle_id = :'v1'),
  jsonb_build_object('service_id', :'oil_service'::uuid, 'service_date', private.today_bogota() - 20, 'km', 8000,
    'expires_on', null, 'is_approximate', false),
  'due_inputs: baseline is the latest non-voided service');
select is(
  (select readings from due where vehicle_id = :'v1'),
  jsonb_build_array(
    jsonb_build_object('date', private.today_bogota(), 'km', 10000),
    jsonb_build_object('date', private.today_bogota() - 10, 'km', 9000),
    jsonb_build_object('date', private.today_bogota() - 20, 'km', 8000),
    jsonb_build_object('date', private.today_bogota() - 200, 'km', 1000)),
  'due_inputs: readings = last 90 days + oldest, newest first; voided service reading excluded');
select is((select rules from due where vehicle_id = :'v3'), '[]'::jsonb, 'due_inputs: a vehicle without rules has an empty list');
select ok(
  (select bool_and(position('ABC123' in d::text) = 0 and position('NOTA-PRIVADA' in d::text) = 0
    and position('TALLER-PRIVADO' in d::text) = 0 and position('123456' in d::text) = 0
    and position('example.test' in d::text) = 0) from due d),
  'due_inputs: never returns plate, notes, workshop, cost or email');
select is(
  (select array_agg(n order by n) from pg_proc p, unnest(p.proargnames) n
    where p.oid = 'public.notifications_due_inputs(text, integer, uuid)'::regprocedure
      and n not like 'p\_%'),
  array['readings', 'rules', 'user_id', 'vehicle_alias', 'vehicle_id']::text[],
  'due_inputs: returns exactly the documented columns');

set local role anon;
select vehicle_id as page1 from public.notifications_due_inputs(:'secret', 1, null) \gset
select is(:'page1'::uuid, least(:'v1'::uuid, :'v3'::uuid), 'due_inputs: page 1 holds the lowest vehicle id');
select is((select vehicle_id from public.notifications_due_inputs(:'secret', 1, :'page1')), greatest(:'v1'::uuid, :'v3'::uuid),
  'due_inputs: the next page starts after p_after');
select is((select count(*) from public.notifications_due_inputs(:'secret', 1, greatest(:'v1'::uuid, :'v3'::uuid))), 0::bigint,
  'due_inputs: past the last vehicle the page is empty');
select throws_ok(format($$select * from public.notifications_due_inputs(%L, 0)$$, :'secret'),
  '22023', 'invalid_input', 'due_inputs: limit 0 rejected');
select throws_ok(format($$select * from public.notifications_due_inputs(%L, 101)$$, :'secret'),
  '22023', 'invalid_input', 'due_inputs: limit 101 rejected (max 100 vehicles per page)');
select lives_ok(format($$select * from public.notifications_due_inputs(%L, 100)$$, :'secret'),
  'due_inputs: limit 100 accepted');
reset role;

-- Shared account: Vera (subscribed) and Walt (no subscription) also belong to Sara's account.
select tests.create_user('vera');
select tests.create_user('walt');
select id as vera_id from tests.users where name = 'vera' \gset
select id as walt_id from tests.users where name = 'walt' \gset
insert into public.account_members (account_id, user_id, role) values (:'sara_acct', :'vera_id', 'owner'), (:'sara_acct', :'walt_id', 'owner');
select tests.authenticate_as('vera');
insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://web.push.apple.com/vera-1', :'p256dh', :'authkey');
reset role;

set local role anon;
create temp table pages on commit drop as
  select 1 as page, d.* from public.notifications_due_inputs(:'secret', 1, null) d;
insert into pages select 2, d.* from public.notifications_due_inputs(:'secret', 1, coalesce((select vehicle_id from pages where page = 1 order by vehicle_id desc limit 1), 'ffffffff-ffff-ffff-ffff-ffffffffffff')) d;
insert into pages select 3, d.* from public.notifications_due_inputs(:'secret', 1, coalesce((select vehicle_id from pages where page = 2 order by vehicle_id desc limit 1), 'ffffffff-ffff-ffff-ffff-ffffffffffff')) d;
reset role;

select results_eq(
  'select page, vehicle_id, user_id from pages order by page, user_id',
  format($$select * from (values
      (1, least(%1$L::uuid, %2$L::uuid), least(%3$L::uuid, %4$L::uuid)),
      (1, least(%1$L::uuid, %2$L::uuid), greatest(%3$L::uuid, %4$L::uuid)),
      (2, greatest(%1$L::uuid, %2$L::uuid), least(%3$L::uuid, %4$L::uuid)),
      (2, greatest(%1$L::uuid, %2$L::uuid), greatest(%3$L::uuid, %4$L::uuid))) v order by 1, 3$$,
    :'v1', :'v3', :'sara_id', :'vera_id'),
  'due_inputs: limit 1 = one vehicle per page with every subscribed member once; nothing after the last page');
select is((select count(*) from pages where user_id = :'walt_id'), 0::bigint,
  'due_inputs: a member without a push subscription is not returned, even in a shared account');

-- Without any subscription the users drop out.
delete from public.push_subscriptions where user_id in (:'sara_id', :'vera_id');
set local role anon;
select is((select count(*) from public.notifications_due_inputs(:'secret', 100, null)), 0::bigint,
  'due_inputs: an account whose members have no push subscription is not returned');
reset role;

-- ============================================================================================
-- 11. Retention (Q11)
-- ============================================================================================
update public.notification_log set created_at = now() - interval '13 months'
where id = :'r1' or cycle_key in ('failed-later', 'pending-fresh');
update public.notification_log set created_at = now() - interval '11 months' where id = :'r2';
select results_eq(
  $$select cycle_key, status::text from public.notification_log where created_at < now() - interval '12 months' order by 1$$,
  format($$values ('failed-later', 'failed'), ('none', 'sent'), ('pending-fresh', 'pending')$$),
  'purge_old_log setup: old sent, failed and pending rows');
set local role anon;
select is(public.notifications_purge_old_log(:'secret'), 1, 'purge_old_log: deletes only the old finished row');
reset role;
select ok(
  not exists (select 1 from public.notification_log where id = :'r1')
  and exists (select 1 from public.notification_log where id = :'r2'),
  'purge_old_log: the old sent row is gone; a younger finished row is kept');
select is(
  (select count(*) from public.notification_log where cycle_key in ('failed-later', 'pending-fresh')), 2::bigint,
  'purge_old_log: old pending and failed rows are kept (still in the retry flow)');

-- Deleting the recipient deletes their log rows.
delete from auth.users where id = :'sara_id';
select is((select count(*) from public.notification_log where user_id = :'sara_id'), 0::bigint,
  'deleting the user deletes their log rows (cascade)');

select * from finish();
rollback;
