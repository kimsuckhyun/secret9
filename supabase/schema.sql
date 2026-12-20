-- =============================================================================
--  SECRET 9 — schema.sql  (PostgreSQL 15 / Supabase)
--
--  Load order: schema.sql → policies.sql → functions.sql → seed.sql
--  All tables use the s9_ prefix. Clients never touch tables directly:
--  every game action goes through public.s9_call(jsonb) (SECURITY DEFINER).
--  Only s9_signals is readable by anon (Realtime "something changed" ping).
--
--  Conventions
--    * ids are uuid (gen_random_uuid(), built into PG13+)
--    * all times are timestamptz truncated to milliseconds; the API exposes
--      them as epoch-ms integers (see s9_ms() in functions.sql)
--    * *_seq identity columns only exist to give stable insertion order
-- =============================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- -----------------------------------------------------------------------------
-- Master data (filled by seed.sql, generated from data/*.json)
-- -----------------------------------------------------------------------------

-- 기본 미션 원본 (data/missions.json)
create table if not exists public.s9_missions (
  code          text primary key,
  difficulty    integer not null check (difficulty between 1 and 3),
  points        integer not null check (points > 0),
  content       text    not null,
  needs_target  boolean not null default false,
  min_people    integer not null default 1 check (min_people >= 0),
  category      text    not null default 'custom',
  keyword       text    not null default '',
  tags          text[]  not null default '{}',
  consent       boolean not null default false,
  word_type     text    check (word_type in ('word', 'phrase')),
  active        boolean not null default true,
  sort_order    integer not null default 0
);

-- 비밀 직업 원본 (data/roles.json)
create table if not exists public.s9_roles (
  key          text primary key,
  name         text    not null,
  en           text    not null,
  uses         integer not null default 1 check (uses >= 0),
  kind         text    not null check (kind in ('player', 'mission', 'none', 'auto')),
  description  text    not null default '',
  sort_order   integer not null default 0
);

-- 돌발 미션 원본 (data/emergency_missions.json)
create table if not exists public.s9_emergency_missions (
  code          text primary key,
  content       text    not null,
  limit_min     integer not null check (limit_min > 0),
  reward        integer not null default 50,
  needs_target  boolean not null default false,
  min_people    integer not null default 1 check (min_people >= 0),
  tags          text[]  not null default '{}',
  consent       boolean not null default false,
  active        boolean not null default true,
  sort_order    integer not null default 0
);

-- 지정 단어 (data/words.json) — word_type 미션 배정 시 하나를 고른다
create table if not exists public.s9_words (
  word_type   text    not null check (word_type in ('word', 'phrase')),
  word        text    not null,
  sort_order  integer not null default 0,
  primary key (word_type, word)
);

-- -----------------------------------------------------------------------------
-- Rooms & players
-- -----------------------------------------------------------------------------

create table if not exists public.s9_rooms (
  id                   uuid primary key default gen_random_uuid(),
  room_code            text not null unique check (room_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  room_name            text not null check (char_length(room_name) between 1 and 30),
  status               text not null default 'LOBBY'
                         check (status in ('LOBBY', 'READY', 'ACTIVE', 'REVIEW', 'FINISHED')),
  settings             jsonb not null,
  admin_password_hash  text not null,              -- crypt(pw, gen_salt('bf'))
  admin_token_hash     text,                       -- sha256 hex of the admin session token
  created_at           timestamptz not null default now(),
  started_at           timestamptz,
  ends_at              timestamptz,
  ended_at             timestamptz,
  finished_at          timestamptz,
  warned_30            boolean not null default false,
  warned_10            boolean not null default false,
  results              jsonb                        -- §6.4 Results, set by admin_finalize
);

create table if not exists public.s9_players (
  id               uuid primary key default gen_random_uuid(),
  room_id          uuid not null references public.s9_rooms(id) on delete cascade,
  join_seq         bigint generated always as identity,
  nickname         text not null check (char_length(nickname) between 1 and 12),
  avatar           text not null check (avatar ~ '^a([1-9]|1[0-2])$'),
  session_hash     text not null,                  -- sha256 hex of the player session token
  recovery_hash    text not null,                  -- crypt(recovery_code, gen_salt('bf'))
  failed_attempts  integer not null default 0,
  locked_until     timestamptz,
  agent_code       text check (agent_code ~ '^[0-9]{3}$'),
  job_key          text,
  job_uses_left    integer not null default 0,
  snipes_left      integer not null default 0 check (snipes_left >= 0),
  swaps_left       integer not null default 0 check (swaps_left >= 0),
  intro_seen       boolean not null default false,
  is_ready         boolean not null default false,
  is_admin         boolean not null default false,
  prophecy_code    text,
  thief_target_id  uuid references public.s9_players(id) on delete set null,
  shield_used      boolean not null default false,
  last_seen        timestamptz,
  joined_at        timestamptz not null default now()
);
create unique index if not exists s9_players_nick_uq    on public.s9_players (room_id, lower(nickname));
create unique index if not exists s9_players_admin_uq   on public.s9_players (room_id) where is_admin;
create unique index if not exists s9_players_agent_uq   on public.s9_players (room_id, agent_code) where agent_code is not null;
create index        if not exists s9_players_session_ix on public.s9_players (session_hash);
create index        if not exists s9_players_room_ix    on public.s9_players (room_id, joined_at, join_seq);

-- 비밀 타깃: ord = 시작 시 섞은 순서 (Results.chain)
create table if not exists public.s9_targets (
  room_id     uuid not null references public.s9_rooms(id) on delete cascade,
  player_id   uuid primary key references public.s9_players(id) on delete cascade,
  target_id   uuid not null references public.s9_players(id) on delete cascade,
  ord         integer not null,
  created_at  timestamptz not null default now(),
  unique (room_id, target_id),
  unique (room_id, ord),
  check (player_id <> target_id)
);

-- 방 전용 미션 풀 (방 생성 시 s9_missions 를 복사, LOBBY/READY 에서 편집)
create table if not exists public.s9_room_missions (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.s9_rooms(id) on delete cascade,
  code          text    not null,
  difficulty    integer not null check (difficulty between 1 and 3),
  points        integer not null,
  content       text    not null,
  needs_target  boolean not null default false,
  min_people    integer not null default 1,
  category      text    not null default 'custom',
  keyword       text    not null default '',
  tags          text[]  not null default '{}',
  consent       boolean not null default false,
  word_type     text    check (word_type in ('word', 'phrase')),
  active        boolean not null default true,
  sort_order    integer not null default 0,
  unique (room_id, code)
);

-- 배정된 기본 미션 (원본 내용을 스냅샷으로 복사)
create table if not exists public.s9_player_missions (
  id               uuid primary key default gen_random_uuid(),
  seq              bigint generated always as identity,
  room_id          uuid not null references public.s9_rooms(id) on delete cascade,
  player_id        uuid not null references public.s9_players(id) on delete cascade,
  room_mission_id  uuid references public.s9_room_missions(id) on delete set null,
  slot             integer not null check (slot between 1 and 6),
  code             text    not null,
  difficulty       integer not null check (difficulty between 1 and 3),
  points           integer not null,
  content          text    not null,
  needs_target     boolean not null default false,
  consent          boolean not null default false,
  category         text    not null default 'custom',
  keyword          text    not null default '',
  word             text,
  status           text    not null default 'ASSIGNED'
                     check (status in ('ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED',
                                       'REJECTED', 'EXPIRED', 'REPLACED')),
  assigned_at      timestamptz not null,
  opened_at        timestamptz,
  replaced_at      timestamptz,
  submitted_at     timestamptz,
  judged_at        timestamptz,
  report_content   text,
  performed_at     timestamptz,
  related_ids      uuid[] not null default '{}',
  witness_id       uuid references public.s9_players(id) on delete set null,
  photo_data       text check (photo_data is null or char_length(photo_data) <= 400000),
  is_double        boolean not null default false,
  ghost_at         timestamptz,
  ghost_consumed   boolean not null default false,
  nullified_by     uuid references public.s9_players(id) on delete set null,
  nullified_at     timestamptz
);
-- 한 slot 에 살아 있는 미션은 1개 (REPLACED 행은 이력)
create unique index if not exists s9_pm_live_slot_uq on public.s9_player_missions (player_id, slot) where status <> 'REPLACED';
create index if not exists s9_pm_player_ix on public.s9_player_missions (player_id, slot, assigned_at, seq);
create index if not exists s9_pm_room_ix   on public.s9_player_missions (room_id, status);

create table if not exists public.s9_snipes (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references public.s9_rooms(id) on delete cascade,
  sniper_id      uuid not null references public.s9_players(id) on delete cascade,
  target_id      uuid not null references public.s9_players(id) on delete cascade,
  suspicious     text not null check (char_length(suspicious) between 1 and 300),
  guess          text not null check (char_length(guess) between 1 and 300),
  evidence       text not null default '' check (char_length(evidence) <= 300),
  request_id     text not null,
  created_at     timestamptz not null,
  judged         boolean not null default false,
  matched_pm_id  uuid references public.s9_player_missions(id) on delete set null,
  judged_at      timestamptz,
  unique (sniper_id, request_id),
  check (sniper_id <> target_id)
);
create index if not exists s9_snipes_room_ix on public.s9_snipes (room_id, created_at, id);

create table if not exists public.s9_skill_logs (
  id             uuid primary key default gen_random_uuid(),
  seq            bigint generated always as identity,
  room_id        uuid not null references public.s9_rooms(id) on delete cascade,
  player_id      uuid not null references public.s9_players(id) on delete cascade,
  skill          text not null,
  target_player  uuid references public.s9_players(id) on delete set null,
  target_pm      uuid references public.s9_player_missions(id) on delete set null,
  result_text    text not null,
  request_id     text not null,
  created_at     timestamptz not null,
  unique (player_id, request_id)
);
create index if not exists s9_skill_logs_room_ix on public.s9_skill_logs (room_id, created_at, seq);

create table if not exists public.s9_emergency_events (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.s9_rooms(id) on delete cascade,
  seq           integer not null,
  status        text not null default 'SCHEDULED'
                  check (status in ('SCHEDULED', 'ACTIVE', 'CLOSED', 'CANCELLED')),
  scheduled_at  timestamptz,
  started_at    timestamptz,
  ends_at       timestamptz,
  triggered_by  text check (triggered_by in ('auto', 'admin')),
  unique (room_id, seq)
);

create table if not exists public.s9_emergency_participants (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity,
  room_id         uuid not null references public.s9_rooms(id) on delete cascade,
  event_id        uuid not null references public.s9_emergency_events(id) on delete cascade,
  player_id       uuid not null references public.s9_players(id) on delete cascade,
  code            text    not null,
  content         text    not null,
  needs_target    boolean not null default false,
  limit_min       integer not null,
  reward          integer not null,
  started_at      timestamptz not null,
  ends_at         timestamptz not null,
  status          text not null default 'IN_PROGRESS'
                    check (status in ('IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'REJECTED', 'EXPIRED')),
  report_content  text,
  submitted_at    timestamptz,
  judged_at       timestamptz,
  unique (event_id, player_id)
);
create index if not exists s9_ep_room_ix   on public.s9_emergency_participants (room_id, status);
create index if not exists s9_ep_player_ix on public.s9_emergency_participants (player_id);

-- 점수 변동 기록 (admin_finalize). 같은 이벤트는 한 번만 지급된다.
create table if not exists public.s9_score_events (
  id           bigint generated always as identity primary key,
  room_id      uuid not null references public.s9_rooms(id) on delete cascade,
  player_id    uuid not null references public.s9_players(id) on delete cascade,
  event_type   text not null check (event_type in ('MISSION', 'DOUBLE', 'EMERGENCY', 'SNIPE_HIT',
                                                   'SNIPE_MISS', 'THIEF_GAIN', 'THIEF_LOSS')),
  ref_id       uuid not null,
  points       integer not null,
  description  text not null default '',
  created_at   timestamptz not null,
  unique (room_id, player_id, event_type, ref_id)
);

-- 전체 공지 (모두에게 공개)
create table if not exists public.s9_notices (
  id       bigint generated always as identity primary key,
  room_id  uuid not null references public.s9_rooms(id) on delete cascade,
  at       timestamptz not null,
  kind     text not null check (kind in ('system', 'emergency', 'warning', 'phase')),
  text     text not null
);
create index if not exists s9_notices_room_ix on public.s9_notices (room_id, id);

-- 개인 기록 (본인 + 전체 열람 관리자만)
create table if not exists public.s9_player_logs (
  id         bigint generated always as identity primary key,
  room_id    uuid not null references public.s9_rooms(id) on delete cascade,
  player_id  uuid not null references public.s9_players(id) on delete cascade,
  at         timestamptz not null,
  kind       text not null,
  text       text not null
);
create index if not exists s9_player_logs_player_ix on public.s9_player_logs (player_id, id);

-- Realtime 알림용: 상태가 바뀔 때마다 version +1. anon 이 읽을 수 있는 유일한 테이블.
-- 클라이언트는 room_code 로 필터링한다 (filter: room_code=eq.<CODE>).
create table if not exists public.s9_signals (
  room_id     uuid primary key references public.s9_rooms(id) on delete cascade,
  room_code   text not null unique,
  version     bigint not null default 1,
  status      text not null,
  updated_at  timestamptz not null default now()
);
alter table public.s9_signals replica identity full;
