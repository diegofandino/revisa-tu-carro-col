#!/usr/bin/env bash
# Task 017b concurrency checks, against the LOCAL Supabase stack only (docker container of
# `supabase start`):
#   1. two concurrent notifications_claim_retries never return the same row (SKIP LOCKED + lease);
#   2. two concurrent inserts of the 10th/11th push subscription of one user end with exactly 10;
#   3. two concurrent notifications_reserve with the same key return exactly one id;
#   4. (017c) two users registering the same endpoint at once: one row, owned by one of them, both
#      calls succeed, and neither user's other device is deleted;
#   5. (017c) two concurrent claim_push_test_send calls by one user: exactly one gets true.
# The job secret is an obviously fake test value; its hash is removed afterwards.
set -euo pipefail

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_vehicle-maintenance-pwa}"
psql_db() { docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

SECRET="fake-test-only-concurrency-secret-not-real-0000"
P256DH="BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM"
AUTHKEY="tBHItJI5svbpez7KI4CCXg"
ROWS=20
LIMIT=15
FAILED=0

# Synthetic user (example.test).
USER_ID=$(psql_db -c "insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'concurrency-' || gen_random_uuid() || '@example.test', '', now(), '{}', '{}', now(), now()) returning id;" | head -1)
ACCOUNT_ID=$(psql_db -c "select account_id from public.account_members where user_id = '$USER_ID';")
USER2_ID=$(psql_db -c "insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'concurrency-' || gen_random_uuid() || '@example.test', '', now(), '{}', '{}', now(), now()) returning id;" | head -1)
ACCOUNT2_ID=$(psql_db -c "select account_id from public.account_members where user_id = '$USER2_ID';")
# 't' only when this run inserted the hash, so cleanup never removes a hash it did not create.
ADDED_SECRET=$(psql_db -c "with ins as (insert into private.job_secrets (secret_hash)
  values (extensions.digest(convert_to('$SECRET', 'UTF8'), 'sha256')) on conflict do nothing returning 1)
  select exists (select 1 from ins);")

OUT_A=$(mktemp)
OUT_B=$(mktemp)
cleanup() {
  rm -f "$OUT_A" "$OUT_B"
  psql_db -c "delete from public.accounts where id in ('$ACCOUNT_ID', '$ACCOUNT2_ID');
    delete from auth.users where id in ('$USER_ID', '$USER2_ID');" >/dev/null
  if [[ "$ADDED_SECRET" == "t" ]]; then
    psql_db -c "delete from private.job_secrets where secret_hash = extensions.digest(convert_to('$SECRET', 'UTF8'), 'sha256');" >/dev/null
  fi
}
trap cleanup EXIT

# Runs the SQL on stdin in two parallel sessions; outputs go to $OUT_A / $OUT_B.
run_pair() {
  local sql
  sql=$(cat)
  printf '%s\n' "${sql//@S@/A}" | psql_db >"$OUT_A" 2>&1 & local pid_a=$!
  printf '%s\n' "${sql//@S@/B}" | psql_db >"$OUT_B" 2>&1 & local pid_b=$!
  wait "$pid_a" || true
  wait "$pid_b" || true
}
ids() { grep -E '^[0-9a-f-]{36}$' "$1" || true; }
report() { # $1 = ok?, $2 = message
  if [[ "$1" == "yes" ]]; then echo "ok - $2"; else echo "not ok - $2" >&2; cat "$OUT_A" "$OUT_B" >&2; FAILED=1; fi
}

# ---------- 1. claim_retries ----------
psql_db -c "insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel, status, attempts, next_attempt_at)
  select '$USER_ID', gen_random_uuid(), 'soon', 'none', 'push', 'failed', 1, now() - interval '1 hour'
  from generate_series(1, $ROWS);" >/dev/null

# Each session claims as the job does (anon + secret) and keeps its transaction open for a while,
# so the other one runs while the rows are still locked.
run_pair <<SQL
begin;
set local role anon;
select id from public.notifications_claim_retries('$SECRET', $LIMIT) where user_id = '$USER_ID';
select 'claim_ms=' || round(extract(epoch from clock_timestamp() - transaction_timestamp()) * 1000)::int;
select pg_sleep(1);
commit;
SQL

COUNT_A=$(ids "$OUT_A" | wc -l | tr -d ' ')
COUNT_B=$(ids "$OUT_B" | wc -l | tr -d ' ')
UNIQUE=$( (ids "$OUT_A"; ids "$OUT_B") | sort -u | wc -l | tr -d ' ')
TOTAL=$((COUNT_A + COUNT_B))
# A claim that waited for the other session's locks would take ~1 s (its pg_sleep); SKIP LOCKED does not wait.
MAX_MS=$(cat "$OUT_A" "$OUT_B" | sed -n 's/^claim_ms=//p' | sort -n | tail -1)
CLAIMED_DB=$(psql_db -c "select count(*) from public.notification_log
  where user_id = '$USER_ID' and status = 'pending' and attempts = 2 and next_attempt_at > now();")
if [[ "$TOTAL" == "$ROWS" && "$UNIQUE" == "$ROWS" && "$CLAIMED_DB" == "$ROWS" && "$COUNT_A" -gt 0 && "$COUNT_B" -gt 0 && "${MAX_MS:-9999}" -lt 500 ]]; then
  report yes "concurrent claim_retries: $COUNT_A + $COUNT_B rows, no row claimed twice, no claim waited (max ${MAX_MS} ms)"
else
  report no "claim_retries: expected $ROWS distinct rows split across both sessions, got a=$COUNT_A b=$COUNT_B unique=$UNIQUE claimed=$CLAIMED_DB max_claim_ms=${MAX_MS:-none}"
fi

# ---------- 2. subscription cap under concurrency ----------
# 9 subscriptions first (as the user, so the trigger sets user_id), then two sessions add one each.
psql_db >/dev/null <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$USER_ID","role":"authenticated"}', true);
set local role authenticated;
insert into public.push_subscriptions (endpoint, p256dh, auth)
select 'https://web.push.apple.com/concurrency-$USER_ID-' || g, '$P256DH', '$AUTHKEY' from generate_series(1, 9) g;
commit;
SQL

run_pair <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$USER_ID","role":"authenticated"}', true);
set local role authenticated;
insert into public.push_subscriptions (endpoint, p256dh, auth)
values ('https://web.push.apple.com/concurrency-$USER_ID-@S@', '$P256DH', '$AUTHKEY');
select pg_sleep(1);
commit;
SQL

SUBS=$(psql_db -c "select count(*) from public.push_subscriptions where user_id = '$USER_ID';")
CAP_REJECTED=$(cat "$OUT_A" "$OUT_B" | grep -c "push_subscription_limit_reached" || true)
if [[ "$SUBS" == "10" && "$CAP_REJECTED" == "1" ]]; then
  report yes "concurrent 10th/11th subscription: exactly 10 stored, 1 rejected with push_subscription_limit_reached"
else
  report no "subscription cap: expected 10 rows and 1 rejection, got rows=$SUBS rejected=$CAP_REJECTED"
fi

# ---------- 3. reserve with the same key ----------
VEHICLE_ID=$(psql_db <<SQL | grep -E '^[0-9a-f-]{36}$' | head -1
begin;
select set_config('request.jwt.claims', '{"sub":"$USER_ID","role":"authenticated"}', true);
set local role authenticated;
select public.create_vehicle('$ACCOUNT_ID', 'car', 'Concurrente', 1000);
commit;
SQL
)
RULE_ID=$(psql_db <<SQL | grep -E '^[0-9a-f-]{36}$' | head -1
begin;
select set_config('request.jwt.claims', '{"sub":"$USER_ID","role":"authenticated"}', true);
set local role authenticated;
insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id, interval_km)
select '$ACCOUNT_ID', '$VEHICLE_ID', id, 5000 from public.maintenance_types where code = 'oil_change' returning id;
commit;
SQL
)

run_pair <<SQL
begin;
set local role anon;
select 'reserved=' || coalesce(public.notifications_reserve('$SECRET', '$USER_ID', '$RULE_ID', 'soon', 'none', 'push')::text, 'null');
select pg_sleep(1);
commit;
SQL

RESERVED_IDS=$(cat "$OUT_A" "$OUT_B" | grep -cE '^reserved=[0-9a-f-]{36}$' || true)
RESERVED_NULL=$(cat "$OUT_A" "$OUT_B" | grep -c '^reserved=null$' || true)
LOG_ROWS=$(psql_db -c "select count(*) from public.notification_log where subject_id = '$RULE_ID';")
if [[ "$RESERVED_IDS" == "1" && "$RESERVED_NULL" == "1" && "$LOG_ROWS" == "1" ]]; then
  report yes "concurrent reserve with the same key: exactly one id, the other call got null, one log row"
else
  report no "reserve: expected 1 id + 1 null + 1 row, got ids=$RESERVED_IDS nulls=$RESERVED_NULL rows=$LOG_ROWS"
fi

# ---------- 4. (017c) two users register the same endpoint at once ----------
# Each user first gets one other device; then both register the shared endpoint in parallel and keep
# their transaction open, so the second one has to wait for the first (advisory lock on the endpoint).
SHARED="https://web.push.apple.com/concurrency-shared-$USER_ID"
psql_db -c "delete from public.push_subscriptions where user_id in ('$USER_ID', '$USER2_ID');" >/dev/null
for uid in "$USER_ID" "$USER2_ID"; do
  psql_db >/dev/null <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$uid","role":"authenticated"}', true);
set local role authenticated;
select public.register_push_subscription('https://web.push.apple.com/concurrency-other-$uid', '$P256DH', '$AUTHKEY');
commit;
SQL
done

run_pair <<SQL
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', case '@S@' when 'A' then '$USER_ID' else '$USER2_ID' end, 'role', 'authenticated')::text, true);
set local role authenticated;
select 'registered=' || public.register_push_subscription('$SHARED', '$P256DH', '$AUTHKEY');
select pg_sleep(1);
commit;
SQL

REGISTERED=$(cat "$OUT_A" "$OUT_B" | grep -cE '^registered=[0-9a-f-]{36}$' || true)
SHARED_ROWS=$(psql_db -c "select count(*) from public.push_subscriptions where endpoint = '$SHARED';")
SHARED_OWNER_OK=$(psql_db -c "select count(*) from public.push_subscriptions
  where endpoint = '$SHARED' and user_id in ('$USER_ID', '$USER2_ID');")
OTHERS=$(psql_db -c "select count(*) from public.push_subscriptions
  where endpoint in ('https://web.push.apple.com/concurrency-other-$USER_ID', 'https://web.push.apple.com/concurrency-other-$USER2_ID');")
if [[ "$REGISTERED" == "2" && "$SHARED_ROWS" == "1" && "$SHARED_OWNER_OK" == "1" && "$OTHERS" == "2" ]]; then
  report yes "concurrent register of one endpoint by two users: both calls ok, one row owned by one of them, other devices kept"
else
  report no "register race: expected 2 ok calls, 1 shared row of one of the users, 2 other devices; got ok=$REGISTERED rows=$SHARED_ROWS owner_ok=$SHARED_OWNER_OK others=$OTHERS"
fi

# ---------- 5. (017c) test-notification rate limit under concurrency ----------
psql_db -c "delete from private.push_test_sends where user_id = '$USER_ID';" >/dev/null
run_pair <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$USER_ID","role":"authenticated"}', true);
set local role authenticated;
select 'claimed=' || public.claim_push_test_send();
select pg_sleep(1);
commit;
SQL

CLAIMED_TRUE=$(cat "$OUT_A" "$OUT_B" | grep -c '^claimed=true$' || true)
CLAIMED_FALSE=$(cat "$OUT_A" "$OUT_B" | grep -c '^claimed=false$' || true)
if [[ "$CLAIMED_TRUE" == "1" && "$CLAIMED_FALSE" == "1" ]]; then
  report yes "concurrent claim_push_test_send by one user: exactly one true, the other false"
else
  report no "test-send claim race: expected 1 true + 1 false, got true=$CLAIMED_TRUE false=$CLAIMED_FALSE"
fi

exit "$FAILED"
