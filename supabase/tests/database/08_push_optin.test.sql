-- Web Push opt-in (task 017c): register_push_subscription (move an endpoint to the current user,
-- never touch anything else, anon denied, cap kept) and the durable test-notification rate limit.
-- Endpoints and keys are synthetic test values.
begin;
\ir helpers.psql
select plan(44);

\set p256dh 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM'
\set authkey 'tBHItJI5svbpez7KI4CCXg'
\set e1 'https://web.push.apple.com/fake-shared-device'
\set e2 'https://web.push.apple.com/fake-ana-other-device'

select tests.create_user('ana');
select tests.create_user('beto');
select id as ana_id from tests.users where name = 'ana' \gset
select id as beto_id from tests.users where name = 'beto' \gset

-- ============================================================================================
-- 1. Catalog: definer settings and grants (signed-in users only)
-- ============================================================================================
select ok(
  (select bool_and(p.prosecdef and 'search_path=""' = any (p.proconfig) and p.proowner = 'postgres'::regrole)
    from pg_proc p where p.oid in ('public.register_push_subscription(text, text, text)'::regprocedure,
      'public.claim_push_test_send()'::regprocedure)),
  'both functions are security definer, owned by postgres, search_path empty');
select ok(has_function_privilege('authenticated', 'public.register_push_subscription(text, text, text)', 'EXECUTE'),
  'authenticated can execute register_push_subscription');
select ok(has_function_privilege('authenticated', 'public.claim_push_test_send()', 'EXECUTE'),
  'authenticated can execute claim_push_test_send');
select ok(
  not has_function_privilege('anon', 'public.register_push_subscription(text, text, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.claim_push_test_send()', 'EXECUTE'),
  'anon cannot execute either function');
select ok(
  not has_function_privilege('service_role', 'public.register_push_subscription(text, text, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.claim_push_test_send()', 'EXECUTE'),
  'service_role cannot execute either function (least privilege)');
select is(
  (select count(*) from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid in ('public.register_push_subscription(text, text, text)'::regprocedure,
      'public.claim_push_test_send()'::regprocedure) and a.grantee = 0),
  0::bigint, 'PUBLIC has no EXECUTE on either function');
select ok(
  not has_table_privilege('authenticated', 'private.push_test_sends', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('anon', 'private.push_test_sends', 'SELECT, INSERT, UPDATE, DELETE'),
  'users have no privilege on private.push_test_sends');

-- ============================================================================================
-- 2. Denied without a session
-- ============================================================================================
set local role anon;
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  '42501', null, 'anon cannot call register_push_subscription');
select throws_ok('select public.claim_push_test_send()', '42501', null, 'anon cannot call claim_push_test_send');
reset role;

select set_config('request.jwt.claims', '', true);
set local role authenticated;
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  '42501', 'not_authenticated', 'register_push_subscription without auth.uid() is rejected');
select throws_ok('select public.claim_push_test_send()', '42501', 'not_authenticated',
  'claim_push_test_send without auth.uid() is rejected');
reset role;

-- ============================================================================================
-- 3. Register, validate, move A -> B
-- ============================================================================================
select tests.authenticate_as('ana');
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  'Ana registers the shared device');
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e2', :'p256dh', :'authkey'),
  'Ana registers another device');
select is((select count(*) from public.push_subscriptions), 2::bigint, 'Ana sees her two subscriptions');
select is((select user_id from public.push_subscriptions where endpoint = :'e1'), :'ana_id'::uuid,
  'user_id is the caller');
select id as ana_e1_id from public.push_subscriptions where endpoint = :'e1' \gset
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  'registering the same device again is idempotent');
select is((select count(*) from public.push_subscriptions), 2::bigint, 're-registering does not add a row');
select isnt((select id from public.push_subscriptions where endpoint = :'e1'), :'ana_e1_id'::uuid,
  're-registering replaces the row (delete + insert)');

-- Input validation: the table CHECKs (shared allowlist and key lengths) still apply.
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
    'https://evil.example/x', :'p256dh', :'authkey'), '23514', null, 'an endpoint outside the allowlist is rejected');
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
    'http://web.push.apple.com/x', :'p256dh', :'authkey'), '23514', null, 'an http:// endpoint is rejected');
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
    'https://web.push.apple.com/bad-key', left(:'p256dh', 80), :'authkey'), '23514', null,
  'a p256dh key of the wrong length is rejected');
select throws_ok(format($$select public.register_push_subscription(%L, null, %L)$$, :'e1', :'authkey'),
  '22023', 'invalid_input', 'a missing key is rejected');
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
    'https://web.push.apple.com/' || repeat('a', 2000), :'p256dh', :'authkey'), '22023', 'invalid_input',
  'an oversized endpoint is rejected before any work');
reset role;

-- Beto subscribes on the shared device: the endpoint moves to him.
select tests.authenticate_as('beto');
select is((select count(*) from public.push_subscriptions), 0::bigint, 'Beto sees none of Ana''s rows');
select is(tests.rows_affected('delete from public.push_subscriptions'), 0, 'Beto cannot delete Ana''s rows directly');
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  'Beto registers the shared device');
select is((select count(*) from public.push_subscriptions where endpoint = :'e1'), 1::bigint,
  'Beto now sees the shared device as his');
select is((select count(*) from public.push_subscriptions), 1::bigint, 'Beto sees only that row');
reset role;

select is((select user_id from public.push_subscriptions where endpoint = :'e1'), :'beto_id'::uuid,
  'the shared endpoint now belongs to Beto (one row, globally unique)');
select is((select count(*) from public.push_subscriptions where user_id = :'ana_id' and endpoint = :'e2'), 1::bigint,
  'Ana''s other device is untouched by Beto''s registration');
select is((select count(*) from public.push_subscriptions where user_id = :'ana_id'), 1::bigint,
  'Ana keeps exactly her other device');

-- A new endpoint by Beto never deletes Ana's rows.
select tests.authenticate_as('beto');
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
  'https://fcm.googleapis.com/fcm/send/fake-beto', :'p256dh', :'authkey'), 'Beto registers another device');
reset role;
select is((select count(*) from public.push_subscriptions where user_id = :'ana_id'), 1::bigint,
  'registering a different endpoint leaves Ana''s rows alone');

-- ============================================================================================
-- 4. Cap: 10 per user still enforced, also when moving a device
-- ============================================================================================
select tests.authenticate_as('beto');
select lives_ok(format($$select public.register_push_subscription('https://web.push.apple.com/fake-beto-' || g, %L, %L)
    from generate_series(3, 10) g$$, :'p256dh', :'authkey'), 'Beto fills his 10 subscriptions');
select is((select count(*) from public.push_subscriptions), 10::bigint, 'Beto has 10 subscriptions');
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$,
    'https://web.push.apple.com/fake-beto-11', :'p256dh', :'authkey'),
  'P0001', 'push_subscription_limit_reached', 'the 11th subscription is rejected');
select throws_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e2', :'p256dh', :'authkey'),
  'P0001', 'push_subscription_limit_reached', 'moving a device to a user at the cap is rejected');
select lives_ok(format($$select public.register_push_subscription(%L, %L, %L)$$, :'e1', :'p256dh', :'authkey'),
  'at the cap, re-registering one of his own devices still works');
reset role;
select is((select user_id from public.push_subscriptions where endpoint = :'e2'), :'ana_id'::uuid,
  'the rejected move left Ana''s row in place (rolled back)');

-- ============================================================================================
-- 5. Test-notification rate limit (1 per minute per user)
-- ============================================================================================
select tests.authenticate_as('ana');
select is(public.claim_push_test_send(), true, 'the first test notification is allowed');
select is(public.claim_push_test_send(), false, 'a second one within a minute is refused');
reset role;

select tests.authenticate_as('beto');
select is(public.claim_push_test_send(), true, 'the limit is per user');
reset role;

update private.push_test_sends set last_sent_at = now() - interval '61 seconds' where user_id = :'ana_id';
select tests.authenticate_as('ana');
select is(public.claim_push_test_send(), true, 'after a minute the next test notification is allowed');
reset role;

delete from auth.users where id = :'ana_id';
select is((select count(*) from private.push_test_sends where user_id = :'ana_id'), 0::bigint,
  'deleting the user deletes their rate-limit row (cascade)');

select * from finish();
rollback;
