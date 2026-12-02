begin;

create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000000001', 'owner@test.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'other@test.invalid');

insert into public.sessions (id, user_id, started_at, source)
values (
  '10000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001',
  '2026-12-01T18:01:48Z',
  'upload'
);

insert into public.metrics (session_id)
values ('10000000-0000-4000-8000-000000000001');

insert into public.evaluations (session_id, breakdown, warnings, rules_version)
values (
  '10000000-0000-4000-8000-000000000001',
  '{}'::jsonb,
  '[]'::jsonb,
  'aerobic-v1'
);

select ok(
  not has_table_privilege('anon', 'public.sessions', 'select'),
  'anon cannot select sessions'
);
select ok(
  not has_table_privilege('anon', 'public.metrics', 'select'),
  'anon cannot select metrics'
);
select ok(
  not has_table_privilege('anon', 'public.evaluations', 'select'),
  'anon cannot select evaluations'
);

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';

select is(
  (select count(*) from public.sessions),
  1::bigint,
  'owner can read their session'
);
select is(
  (select count(*) from public.metrics),
  1::bigint,
  'owner can read metrics for their session'
);
select is(
  (select count(*) from public.evaluations),
  1::bigint,
  'owner can read evaluations for their session'
);

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';

select is(
  (select count(*) from public.sessions),
  0::bigint,
  'another user cannot read the session'
);
select is(
  (select count(*) from public.metrics),
  0::bigint,
  'another user cannot read the session metrics'
);
select is(
  (select count(*) from public.evaluations),
  0::bigint,
  'another user cannot read the session evaluation'
);

select * from finish();
rollback;
