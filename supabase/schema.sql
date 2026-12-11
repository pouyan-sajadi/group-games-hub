-- ============================================================================
-- Group Games Hub — Supabase PostgreSQL Schema
-- Lightweight member profiles, multi-game session history, and leaderboards.
-- Server-side writes use SUPABASE_SERVICE_ROLE_KEY; public/anon API access
-- is locked down via RLS + revoked grants.
-- ============================================================================

-- 1. Members (frictionless username-based profiles for friend gatherings)
create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  display_name text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  total_seconds_played bigint not null default 0 check (total_seconds_played >= 0),
  total_games_played integer not null default 0 check (total_games_played >= 0),
  total_wins integer not null default 0 check (total_wins >= 0)
);

-- 2. Completed Game Sessions (cross-game)
create table if not exists public.game_sessions (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  game_type text not null,
  mode text not null default 'default',
  started_at timestamptz not null default now(),
  ended_at timestamptz not null default now(),
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  winner_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 3. Per-Member Participation & Game-Specific Metrics
create table if not exists public.session_participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.game_sessions(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  team text,
  score numeric not null default 0,
  won boolean not null default false,
  seconds_played integer not null default 0 check (seconds_played >= 0),
  metrics jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (session_id, member_id)
);

-- Helpful Indexes
-- Note: unique(session_id, member_id) already indexes leading column session_id.
create index if not exists idx_members_last_seen_at
  on public.members (last_seen_at desc);

create index if not exists idx_game_sessions_game_type_ended_at
  on public.game_sessions (game_type, ended_at desc);

create index if not exists idx_game_sessions_room_code
  on public.game_sessions (room_code);

create index if not exists idx_session_participants_member_id
  on public.session_participants (member_id);

create index if not exists idx_session_participants_metrics_gin
  on public.session_participants using gin (metrics);

-- Automatic Rollup Trigger: keeps `members` totals accurate whenever a
-- session participant row is inserted (single source of truth).
create or replace function public.sync_member_stats_on_participant_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.members
  set
    total_seconds_played = total_seconds_played + greatest(0, coalesce(new.seconds_played, 0)),
    total_games_played   = total_games_played + 1,
    total_wins           = total_wins + case when new.won then 1 else 0 end,
    last_seen_at         = greatest(last_seen_at, now())
  where id = new.member_id;

  return new;
end;
$$;

revoke execute on function public.sync_member_stats_on_participant_insert()
  from public, anon, authenticated;

drop trigger if exists trg_sync_member_stats on public.session_participants;
create trigger trg_sync_member_stats
  after insert on public.session_participants
  for each row
  execute function public.sync_member_stats_on_participant_insert();

-- Cross-Game Member Leaderboard View (security_invoker respects caller RLS)
create or replace view public.member_leaderboard
with (security_invoker = true) as
with game_counts as (
  select
    sp.member_id,
    gs.game_type,
    count(*) as plays,
    row_number() over (
      partition by sp.member_id
      order by count(*) desc, max(gs.ended_at) desc
    ) as rn
  from public.session_participants sp
  join public.game_sessions gs on gs.id = sp.session_id
  group by sp.member_id, gs.game_type
)
select
  m.id as member_id,
  m.username,
  m.display_name,
  m.total_games_played,
  m.total_wins,
  case
    when m.total_games_played > 0
      then round((m.total_wins::numeric / m.total_games_played::numeric) * 100, 1)
    else 0.0
  end as win_rate_pct,
  m.total_seconds_played,
  round((m.total_seconds_played::numeric / 60.0), 1) as total_minutes_played,
  gc.game_type as favorite_game,
  m.last_seen_at,
  m.created_at
from public.members m
left join game_counts gc
  on gc.member_id = m.id
 and gc.rn = 1
order by
  m.total_wins desc,
  m.total_games_played desc,
  m.total_seconds_played desc;

-- Per-Game Breakdown View (security_invoker respects caller RLS)
create or replace view public.game_leaderboard
with (security_invoker = true) as
select
  gs.game_type,
  m.id as member_id,
  m.username,
  m.display_name,
  count(sp.id) as games_played,
  sum(case when sp.won then 1 else 0 end) as wins,
  round(avg(sp.score), 2) as avg_score,
  max(sp.score) as best_score,
  sum(sp.seconds_played) as seconds_played,
  max(gs.ended_at) as last_played_at
from public.session_participants sp
join public.game_sessions gs on gs.id = sp.session_id
join public.members m on m.id = sp.member_id
group by gs.game_type, m.id, m.username, m.display_name;

-- Row Level Security & Least-Privilege Grants
-- Backend server writes via SUPABASE_SERVICE_ROLE_KEY (which bypasses RLS).
-- Public/anon and authenticated browser roles have no direct table/view access.
alter table public.members enable row level security;
alter table public.game_sessions enable row level security;
alter table public.session_participants enable row level security;

revoke all on table public.members from anon, authenticated;
revoke all on table public.game_sessions from anon, authenticated;
revoke all on table public.session_participants from anon, authenticated;
revoke all on table public.member_leaderboard from anon, authenticated;
revoke all on table public.game_leaderboard from anon, authenticated;
