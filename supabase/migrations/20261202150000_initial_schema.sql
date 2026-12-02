create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  garmin_activity_id bigint,
  started_at timestamptz not null,
  source text not null check (source in ('sync', 'upload')),
  goal text check (goal in ('aerobico', 'anaerobico', 'scarico', 'tecnico', 'partita')),
  rpe smallint check (rpe between 1 and 10),
  notes text,
  status text not null default 'to_complete'
    check (status in ('to_complete', 'completed')),
  fit_path text,
  created_at timestamptz not null default now(),
  constraint sessions_user_garmin_activity_id_key
    unique (user_id, garmin_activity_id),
  constraint sessions_user_started_at_key
    unique (user_id, started_at)
);

create table public.metrics (
  session_id uuid primary key references public.sessions (id) on delete cascade,
  duration_s integer,
  hr_avg smallint,
  hr_max smallint,
  te_aerobic numeric,
  te_anaerobic numeric,
  load numeric,
  calories_total integer,
  calories_resting integer,
  calories_active integer,
  sweat_ml integer,
  below_zone1_s integer,
  zone1_s integer,
  zone2_s integer,
  zone3_s integer,
  zone4_s integer,
  zone5_s integer,
  distance_km numeric,
  speed_max_kmh numeric
);

create table public.evaluations (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete cascade,
  score smallint check (score between 1 and 10),
  breakdown jsonb not null default '{}'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  comment text,
  rules_version text,
  session_rpe_load integer,
  created_at timestamptz not null default now()
);

create index sessions_user_created_at_idx
  on public.sessions (user_id, created_at desc);

alter table public.sessions enable row level security;
alter table public.metrics enable row level security;
alter table public.evaluations enable row level security;

revoke all on table public.sessions, public.metrics, public.evaluations
  from anon, authenticated;
grant select, insert, update, delete
  on table public.sessions, public.metrics, public.evaluations
  to authenticated;
grant all on table public.sessions, public.metrics, public.evaluations
  to service_role;

create policy "Users manage their own sessions"
  on public.sessions
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage metrics for their own sessions"
  on public.metrics
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.sessions
      where sessions.id = metrics.session_id
        and sessions.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.sessions
      where sessions.id = metrics.session_id
        and sessions.user_id = (select auth.uid())
    )
  );

create policy "Users manage evaluations for their own sessions"
  on public.evaluations
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.sessions
      where sessions.id = evaluations.session_id
        and sessions.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.sessions
      where sessions.id = evaluations.session_id
        and sessions.user_id = (select auth.uid())
    )
  );

insert into storage.buckets (id, name, public)
values ('fit-files', 'fit-files', false)
on conflict (id) do update
set public = false;

create policy "Users read their own FIT files"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'fit-files'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 1
  );

create policy "Users upload their own FIT files"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'fit-files'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 1
  );

create policy "Users update their own FIT files"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'fit-files'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 1
  )
  with check (
    bucket_id = 'fit-files'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 1
  );

create policy "Users delete their own FIT files"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'fit-files'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and array_length(storage.foldername(name), 1) = 1
  );
