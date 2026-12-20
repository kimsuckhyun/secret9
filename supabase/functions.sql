-- =============================================================================
--  SECRET 9 — functions.sql  (PL/pgSQL, PostgreSQL 15 / Supabase)
--
--  Public entry point (the ONLY function anon/authenticated may execute):
--      public.s9_call(p jsonb) returns jsonb      -- SECURITY DEFINER
--
--  It implements docs/API.md exactly like the offline engine js/engine.js:
--  same ops, same Korean error messages, same JSON shapes (snake_case keys,
--  epoch-ms integers for every time).
--
--  Concurrency
--    * every call runs s9_tick() first; tick only takes a room row lock when
--      something is actually due (emergency close/fire, warnings, game end)
--    * player actions:  room FOR SHARE  → acting player FOR NO KEY UPDATE
--      admin actions:   room FOR NO KEY UPDATE
--      (NO KEY UPDATE is the FOR UPDATE variant that does not conflict with the
--       KEY SHARE locks taken by foreign-key checks, so two players sniping
--       each other cannot deadlock; it still serialises two requests of the
--       same player, so snipes/swaps/skills are charged exactly once)
--    * snipe / use_skill honour request_id (unique per player): a repeated
--      request returns the earlier result and charges nothing
--
--  Errors: RAISE EXCEPTION '<Korean message>' USING ERRCODE = 'P0001'
--  (PostgREST → HTTP 400 {"message": "..."}). One exception: a wrong
--  recovery code must persist the failed-attempt counter, so `recover`
--  answers that case with response.status=400 + {"ok":false,"message":...}
--  instead of raising (a raise would roll the counter back).
--
--  Testing hook: p.debug_now (epoch ms) overrides "now" ONLY when the setting
--  s9.allow_debug_now = 'on' (e.g. ALTER DATABASE ... SET s9.allow_debug_now = 'on').
--  It is never on by default.
-- =============================================================================


-- =============================================================================
-- 0. Pure helpers
-- =============================================================================

-- timestamptz → epoch milliseconds (null-safe)
create or replace function public.s9_ms(t timestamptz) returns bigint
language sql stable parallel safe as $$
  select floor(extract(epoch from t) * 1000)::bigint
$$;

-- epoch milliseconds → timestamptz (exact to the millisecond)
create or replace function public.s9_ts(ms bigint) returns timestamptz
language sql stable parallel safe as $$
  select timestamptz 'epoch' + ms * interval '1 millisecond'
$$;

-- JS String(v): null/undefined → '', scalars → their text
create or replace function public.s9_str(v jsonb) returns text
language sql immutable parallel safe as $$
  select case when v is null or jsonb_typeof(v) = 'null' then ''
              when jsonb_typeof(v) in ('string', 'number', 'boolean') then v #>> '{}'
              else v::text end
$$;

-- JS truthiness with default for null/undefined (engine.js bool(v, d))
create or replace function public.s9_bool(v jsonb, d boolean) returns boolean
language sql immutable parallel safe as $$
  select case when v is null or jsonb_typeof(v) = 'null' then coalesce(d, false)
              when jsonb_typeof(v) = 'boolean' then (v #>> '{}')::boolean
              when jsonb_typeof(v) = 'number'  then (v #>> '{}')::numeric <> 0
              when jsonb_typeof(v) = 'string'  then (v #>> '{}') <> ''
              else true end
$$;

-- JS Number(v) (decimal / exponent notation); null means NaN
create or replace function public.s9_num(v jsonb) returns numeric
language plpgsql immutable parallel safe as $$
declare
  s text;
begin
  if v is null then return null; end if;
  case jsonb_typeof(v)
    when 'number'  then return (v #>> '{}')::numeric;
    when 'boolean' then return case when (v #>> '{}')::boolean then 1 else 0 end;
    when 'null'    then return 0;
    when 'string'  then
      s := regexp_replace(v #>> '{}', '^\s+|\s+$', '', 'g');
      if s = '' then return 0; end if;
      if s ~ '^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]{1,4})?$' then
        begin
          return s::numeric;
        exception when others then
          return null;
        end;
      end if;
      return null;
    else return null;
  end case;
end $$;

-- engine.js int(v, lo, hi, d): Math.round + clamp, NaN → d
create or replace function public.s9_int(v jsonb, lo numeric, hi numeric, d numeric) returns bigint
language plpgsql immutable parallel safe as $$
declare
  n numeric := s9_num(v);
begin
  if n is null then n := d; else n := floor(n + 0.5); end if;
  return greatest(lo, least(hi, n))::bigint;
end $$;

-- string → uuid, null when not a uuid
create or replace function public.s9_uuid(t text) returns uuid
language sql immutable parallel safe as $$
  select case when t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t::uuid end
$$;

-- engine.js text(v, lo, hi, label): CRLF→LF, trim, length check with the same Korean message
create or replace function public.s9_text(v jsonb, lo integer, hi integer, label text) returns text
language plpgsql immutable as $$
declare
  s text := regexp_replace(replace(s9_str(v), E'\r\n', E'\n'), '^\s+|\s+$', '', 'g');
begin
  if char_length(s) < lo or char_length(s) > hi then
    if lo > 0 then
      raise exception '%을(를) %~%자로 입력하세요.', label, lo, hi using errcode = 'P0001';
    else
      raise exception '%은(는) %자 이내로 입력하세요.', label, hi using errcode = 'P0001';
    end if;
  end if;
  return s;
end $$;

-- sha256 hex (tokens are stored only as this hash)
create or replace function public.s9_hash(t text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(digest(t, 'sha256'), 'hex')
$$;

-- 40-char hex session token (160 random bits)
create or replace function public.s9_new_token() returns text
language sql volatile set search_path = public, extensions as $$
  select encode(gen_random_bytes(20), 'hex')
$$;

-- 6-char room code from ABCDEFGHJKLMNPQRSTUVWXYZ23456789 (32 symbols → byte % 32 is unbiased)
create or replace function public.s9_new_room_code() returns text
language plpgsql volatile set search_path = public, extensions as $$
declare
  cs constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea := gen_random_bytes(6);
  s text := '';
  i integer;
begin
  for i in 0..5 loop
    s := s || substr(cs, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return s;
end $$;

-- 6 random digits (rejection sampling → uniform)
create or replace function public.s9_new_recovery_code() returns text
language plpgsql volatile set search_path = public, extensions as $$
declare
  b bytea;
  v bigint;
begin
  loop
    b := gen_random_bytes(4);
    v := (get_byte(b, 0)::bigint << 24) | (get_byte(b, 1)::bigint << 16) | (get_byte(b, 2)::bigint << 8) | get_byte(b, 3)::bigint;
    exit when v < 4294000000;           -- 4294000000 is a multiple of 1e6
  end loop;
  return lpad((v % 1000000)::text, 6, '0');
end $$;

-- Fisher–Yates shuffle of any 1-based array (returns a shuffled copy)
create or replace function public.s9_shuffle(a anyarray) returns anyarray
language plpgsql volatile as $$
declare
  n   integer := coalesce(array_length(a, 1), 0);
  i   integer;
  j   integer;
  tmp a%type;
begin
  for i in reverse n..2 loop
    j := 1 + floor(random() * i)::integer;      -- 1..i
    if j <> i then
      tmp  := array[a[i]];
      a[i] := a[j];
      a[j] := tmp[1];
    end if;
  end loop;
  return a;
end $$;

-- §3 default room settings
create or replace function public.s9_default_settings() returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'max_players', 9, 'duration_min', 180, 'end_at', null, 'mission_count', 3,
    'snipes', 2, 'swaps', 1, 'emergency_on', true, 'emergency_count', 3,
    'emergency_auto', true, 'jobs_on', true, 'admin_plays', true,
    'ctx', jsonb_build_object('food', true, 'song', true, 'photo', true, 'touch', true))
$$;

-- §3 settings normalisation (= engine.js normSettings): x = patch, b = base.
-- Out-of-range numbers are clamped, unknown keys dropped, result always complete.
create or replace function public.s9_settings_norm(x jsonb, b jsonb) returns jsonb
language plpgsql immutable as $$
declare
  d   jsonb := s9_default_settings();
  bb  jsonb;
  bc  jsonb;
  xc  jsonb;
  v_end jsonb;
  e   bigint;
begin
  if x is null or jsonb_typeof(x) <> 'object' then x := '{}'::jsonb; end if;
  bb := d || coalesce(case when jsonb_typeof(b) = 'object' then b end, '{}'::jsonb);
  bc := (d -> 'ctx') || coalesce(case when jsonb_typeof(bb -> 'ctx') = 'object' then bb -> 'ctx' end, '{}'::jsonb);
  xc := coalesce(case when jsonb_typeof(x -> 'ctx') = 'object' then x -> 'ctx' end, '{}'::jsonb);

  if not (x ? 'end_at') then
    v_end := case when s9_bool(bb -> 'end_at', false) then bb -> 'end_at' else 'null'::jsonb end;
  elsif s9_bool(x -> 'end_at', false) then
    e := s9_int(x -> 'end_at', 0, 9e15, 0);
    v_end := case when e = 0 then 'null'::jsonb else to_jsonb(e) end;
  else
    v_end := 'null'::jsonb;
  end if;

  return jsonb_build_object(
    'max_players',     s9_int(coalesce(nullif(x -> 'max_players',     'null'::jsonb), bb -> 'max_players'),     4, 20,   9),
    'duration_min',    s9_int(coalesce(nullif(x -> 'duration_min',    'null'::jsonb), bb -> 'duration_min'),   30, 2880, 180),
    'end_at',          v_end,
    'mission_count',   s9_int(coalesce(nullif(x -> 'mission_count',   'null'::jsonb), bb -> 'mission_count'),   1, 6,    3),
    'snipes',          s9_int(coalesce(nullif(x -> 'snipes',          'null'::jsonb), bb -> 'snipes'),          0, 10,   2),
    'swaps',           s9_int(coalesce(nullif(x -> 'swaps',           'null'::jsonb), bb -> 'swaps'),           0, 5,    1),
    'emergency_on',    s9_bool(x -> 'emergency_on',   s9_bool(bb -> 'emergency_on', false)),
    'emergency_count', s9_int(coalesce(nullif(x -> 'emergency_count', 'null'::jsonb), bb -> 'emergency_count'), 0, 10,   3),
    'emergency_auto',  s9_bool(x -> 'emergency_auto', s9_bool(bb -> 'emergency_auto', false)),
    'jobs_on',         s9_bool(x -> 'jobs_on',        s9_bool(bb -> 'jobs_on', false)),
    'admin_plays',     s9_bool(x -> 'admin_plays',    s9_bool(bb -> 'admin_plays', false)),
    'ctx', jsonb_build_object(
      'food',  s9_bool(xc -> 'food',  s9_bool(bc -> 'food',  false)),
      'song',  s9_bool(xc -> 'song',  s9_bool(bc -> 'song',  false)),
      'photo', s9_bool(xc -> 'photo', s9_bool(bc -> 'photo', false)),
      'touch', s9_bool(xc -> 'touch', s9_bool(bc -> 'touch', false))));
end $$;

-- ctx 태그 허용 여부: ctx[tag] 가 false 인 태그가 하나라도 있으면 제외
create or replace function public.s9_tags_ok(p_tags text[], p_ctx jsonb) returns boolean
language sql immutable as $$
  select not exists (select 1 from unnest(coalesce(p_tags, '{}'::text[])) t where (p_ctx ->> t) = 'false')
$$;

-- §7 배정 가능 조건: min_people <= n-1 and ctx 허용 (active 는 호출 쪽에서 검사)
create or replace function public.s9_pool_ok(p_min integer, p_tags text[], p_n integer, p_ctx jsonb) returns boolean
language sql immutable as $$
  select p_min <= p_n - 1 and s9_tags_ok(p_tags, p_ctx)
$$;

-- 열람 제한 관리자: admin_plays && status in LOBBY/READY/ACTIVE
create or replace function public.s9_restricted(p_settings jsonb, p_status text) returns boolean
language sql immutable as $$
  select s9_bool(p_settings -> 'admin_plays', false) and p_status in ('LOBBY', 'READY', 'ACTIVE')
$$;


-- =============================================================================
-- 1. Infrastructure: signals, notices, logs, lookups, auth
-- =============================================================================

-- Realtime 알림: s9_signals.version +1 (status 동기화)
create or replace function public.s9_bump(p_room uuid, p_now timestamptz) returns void
language sql set search_path = public, extensions as $$
  update s9_signals s
     set version = s.version + 1, status = r.status, room_code = r.room_code, updated_at = p_now
    from s9_rooms r
   where r.id = p_room and s.room_id = p_room
$$;

-- 전체 공지 추가
create or replace function public.s9_notice(p_room uuid, p_now timestamptz, p_kind text, p_text text) returns void
language sql set search_path = public, extensions as $$
  insert into s9_notices (room_id, at, kind, text) values (p_room, p_now, p_kind, p_text)
$$;

-- 개인 기록 추가
create or replace function public.s9_log(p_room uuid, p_player uuid, p_now timestamptz, p_kind text, p_text text) returns void
language sql set search_path = public, extensions as $$
  insert into s9_player_logs (room_id, player_id, at, kind, text) values (p_room, p_player, p_now, p_kind, p_text)
$$;

-- "AGENT 007" (코드가 없으면 닉네임) — 결과 문장용
create or replace function public.s9_agent(p_player uuid) returns text
language sql stable set search_path = public, extensions as $$
  select coalesce((select case when agent_code is not null then 'AGENT ' || agent_code else nickname end
                     from s9_players where id = p_player), '알 수 없음')
$$;

-- 방 코드(trim + 대문자) → room id. 없으면 오류
create or replace function public.s9_find_room(p_code jsonb) returns uuid
language plpgsql stable set search_path = public, extensions as $$
declare
  v_id uuid;
begin
  select id into v_id from s9_rooms where room_code = upper(btrim(s9_str(p_code)));
  if v_id is null then
    raise exception '존재하지 않는 작전 코드입니다.' using errcode = 'P0001';
  end if;
  return v_id;
end $$;

-- 관리자 토큰 검증 (예외 없음)
create or replace function public.s9_admin_ok(p_hash text, p_token jsonb) returns boolean
language sql stable set search_path = public, extensions as $$
  select s9_bool(p_token, false) and p_hash is not null and p_hash = s9_hash(s9_str(p_token))
$$;

-- 세션 토큰 → player id (예외 없음, 잠금 없음)
create or replace function public.s9_player_by_token(p_room uuid, p_token jsonb) returns uuid
language sql stable set search_path = public, extensions as $$
  select id from s9_players
   where s9_bool(p_token, false) and room_id = p_room and session_hash = s9_hash(s9_str(p_token))
$$;

-- 참가자 동작용: 방 FOR SHARE (단계 전환과 직렬화)
create or replace function public.s9_room_share(p_room uuid) returns public.s9_rooms
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms;
begin
  select * into v_r from s9_rooms where id = p_room for share;
  return v_r;
end $$;

-- 참가자 인증 + 행 잠금 (동시 요청 직렬화). 틀리면 '인증 정보가 올바르지 않습니다.'
create or replace function public.s9_auth_player(p_room uuid, p_in jsonb) returns public.s9_players
language plpgsql set search_path = public, extensions as $$
declare
  v_pl s9_players;
begin
  if s9_bool(p_in -> 'token', false) then
    select * into v_pl from s9_players
     where room_id = p_room and session_hash = s9_hash(s9_str(p_in -> 'token'))
     for no key update;
  end if;
  if v_pl.id is null then
    raise exception '인증 정보가 올바르지 않습니다.' using errcode = 'P0001';
  end if;
  return v_pl;
end $$;

-- 관리자 인증 + 방 행 잠금. 틀리면 '관리자 권한이 없습니다.'
create or replace function public.s9_auth_admin(p_room uuid, p_in jsonb) returns public.s9_rooms
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms;
begin
  select * into v_r from s9_rooms where id = p_room for no key update;
  if not s9_admin_ok(v_r.admin_token_hash, p_in -> 'admin') then
    raise exception '관리자 권한이 없습니다.' using errcode = 'P0001';
  end if;
  return v_r;
end $$;


-- =============================================================================
-- 2. Game engine: emergencies, game end, tick
-- =============================================================================

-- 돌발 미션 1개 선택 (§5.7): (이전에 받은 코드 100) + (이번 이벤트에서 이미 배정 10) + random*5 최소
create or replace function public.s9_pick_emergency(p_player uuid, p_taken text[], p_n integer, p_ctx jsonb)
returns public.s9_emergency_missions
language plpgsql volatile set search_path = public, extensions as $$
declare
  v_em s9_emergency_missions;
begin
  select e.* into v_em
    from s9_emergency_missions e
   where e.active and s9_pool_ok(e.min_people, e.tags, p_n, p_ctx)
   order by (case when exists (select 1 from s9_emergency_participants ep
                                where ep.player_id = p_player and ep.code = e.code) then 100 else 0 end)
          + (case when e.code = any (coalesce(p_taken, '{}'::text[])) then 10 else 0 end)
          + random() * 5
   limit 1;
  return v_em;
end $$;

-- 돌발 이벤트 발동 (§5.7, 자동·수동 공통)
create or replace function public.s9_fire_event(p_room uuid, p_event uuid, p_by text, p_now timestamptz) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_r     s9_rooms;
  v_seq   integer;
  v_n     integer;
  v_taken text[] := '{}';
  v_pl    record;
  v_em    s9_emergency_missions;
begin
  select * into v_r from s9_rooms where id = p_room;
  select count(*) into v_n from s9_players where room_id = p_room;
  update s9_emergency_events
     set status = 'ACTIVE', started_at = p_now, triggered_by = p_by
   where id = p_event
   returning seq into v_seq;

  for v_pl in
    select id, prophecy_code from s9_players where room_id = p_room order by joined_at, join_seq
  loop
    v_em := null;
    if v_pl.prophecy_code is not null then               -- 예언자: 미리 본 지령 사용
      select * into v_em from s9_emergency_missions where code = v_pl.prophecy_code;
      update s9_players set prophecy_code = null where id = v_pl.id;
    end if;
    if v_em.code is null then
      v_em := s9_pick_emergency(v_pl.id, v_taken, v_n, v_r.settings -> 'ctx');
    end if;
    continue when v_em.code is null;
    v_taken := v_taken || v_em.code;
    insert into s9_emergency_participants
      (room_id, event_id, player_id, code, content, needs_target, limit_min, reward, started_at, ends_at, status)
    values
      (p_room, p_event, v_pl.id, v_em.code, v_em.content, v_em.needs_target, v_em.limit_min, v_em.reward,
       p_now, p_now + v_em.limit_min * interval '1 minute', 'IN_PROGRESS');
    perform s9_log(p_room, v_pl.id, p_now, 'emergency', format('긴급 지령 #%s 수신', v_seq));
  end loop;

  update s9_emergency_events
     set ends_at = greatest(p_now, coalesce((select max(ep.ends_at) from s9_emergency_participants ep
                                               where ep.event_id = p_event), p_now))
   where id = p_event;
  perform s9_notice(p_room, p_now, 'emergency', format('긴급 지령 #%s 발령', v_seq));
end $$;

-- 게임 종료 처리 (§5.9): ACTIVE → REVIEW
create or replace function public.s9_end_game(p_room uuid, p_now timestamptz) returns void
language plpgsql set search_path = public, extensions as $$
begin
  update s9_emergency_events set status = 'CLOSED'    where room_id = p_room and status = 'ACTIVE';
  update s9_emergency_events set status = 'CANCELLED' where room_id = p_room and status = 'SCHEDULED';
  update s9_emergency_participants set status = 'EXPIRED' where room_id = p_room and status = 'IN_PROGRESS';
  update s9_player_missions set status = 'EXPIRED' where room_id = p_room and status in ('ASSIGNED', 'IN_PROGRESS');
  update s9_rooms set status = 'REVIEW', ended_at = p_now where id = p_room;
  perform s9_notice(p_room, p_now, 'phase', '작전 종료 — 판정 단계');
end $$;

-- tick(room, now) (§4): 모든 호출 앞에서 실행. 바뀐 것이 있으면 true (+ signal bump)
create or replace function public.s9_tick(p_room uuid, p_now timestamptz) returns boolean
language plpgsql set search_path = public, extensions as $$
declare
  v_r   s9_rooms;
  v_ch  boolean := false;
  v_ev  uuid;
begin
  select * into v_r from s9_rooms where id = p_room;
  if v_r.status is distinct from 'ACTIVE' then return false; end if;

  -- cheap check without locks: is anything due?
  if not (
       p_now >= v_r.ends_at
    or (not v_r.warned_30 and v_r.ends_at - p_now <= interval '30 minutes')
    or (not v_r.warned_10 and v_r.ends_at - p_now <= interval '10 minutes')
    or exists (select 1 from s9_emergency_participants ep
                where ep.room_id = p_room and ep.status = 'IN_PROGRESS' and ep.ends_at <= p_now)
    or exists (select 1 from s9_emergency_events e
                where e.room_id = p_room and e.status = 'ACTIVE' and e.ends_at <= p_now)
    or (exists (select 1 from s9_emergency_events e
                 where e.room_id = p_room and e.status = 'SCHEDULED'
                   and e.scheduled_at is not null and e.scheduled_at <= p_now)
        and not exists (select 1 from s9_emergency_events e
                         where e.room_id = p_room and e.status = 'ACTIVE' and e.ends_at > p_now))
  ) then
    return false;
  end if;

  -- something is due: lock the room and re-check under the lock
  select * into v_r from s9_rooms where id = p_room for no key update;
  if v_r.status <> 'ACTIVE' then return false; end if;

  -- 1. 돌발 미션 마감
  update s9_emergency_participants set status = 'EXPIRED'
   where room_id = p_room and status = 'IN_PROGRESS' and ends_at <= p_now;
  if found then v_ch := true; end if;
  update s9_emergency_events set status = 'CLOSED'
   where room_id = p_room and status = 'ACTIVE' and ends_at <= p_now;
  if found then v_ch := true; end if;

  -- 2. 돌발 미션 자동 발동 (seq 가 가장 작은 것 1개)
  if p_now < v_r.ends_at
     and not exists (select 1 from s9_emergency_events where room_id = p_room and status = 'ACTIVE') then
    select id into v_ev from s9_emergency_events
     where room_id = p_room and status = 'SCHEDULED' and scheduled_at is not null and scheduled_at <= p_now
     order by seq limit 1;
    if v_ev is not null then
      perform s9_fire_event(p_room, v_ev, 'auto', p_now);
      v_ch := true;
    end if;
  end if;

  -- 3. 종료 경고 (각 1회)
  if not v_r.warned_30 and v_r.ends_at - p_now <= interval '30 minutes' then
    update s9_rooms set warned_30 = true where id = p_room;
    perform s9_notice(p_room, p_now, 'warning', '작전 종료 30분 전');
    v_ch := true;
  end if;
  if not v_r.warned_10 and v_r.ends_at - p_now <= interval '10 minutes' then
    update s9_rooms set warned_10 = true where id = p_room;
    perform s9_notice(p_room, p_now, 'warning', '작전 종료 10분 전');
    v_ch := true;
  end if;

  -- 4. 게임 종료
  if p_now >= v_r.ends_at then
    perform s9_end_game(p_room, p_now);
    v_ch := true;
  end if;

  if v_ch then perform s9_bump(p_room, p_now); end if;
  return v_ch;
end $$;


-- =============================================================================
-- 3. Views (§6)
-- =============================================================================

-- MissionCard (§6.1). p_admin=true 이면 AdminPlayer 용 nullified/ghost_at 추가
create or replace function public.s9_mission_card(m public.s9_player_missions, p_admin boolean) returns jsonb
language sql stable set search_path = public, extensions as $$
  select jsonb_build_object(
           'id', m.id, 'slot', m.slot, 'code', m.code, 'difficulty', m.difficulty, 'points', m.points,
           'content', m.content, 'needs_target', m.needs_target, 'consent', m.consent, 'word', m.word,
           'status', m.status, 'assigned_at', s9_ms(m.assigned_at), 'opened_at', s9_ms(m.opened_at),
           'replaced_at', s9_ms(m.replaced_at),
           'report', case when m.submitted_at is null then null else jsonb_build_object(
                       'content', m.report_content, 'performed_at', s9_ms(m.performed_at),
                       'related', to_jsonb(m.related_ids), 'witness', m.witness_id,
                       'has_photo', m.photo_data is not null, 'submitted_at', s9_ms(m.submitted_at)) end,
           'double', m.is_double, 'ghost', m.ghost_at is not null)
      || case when p_admin then jsonb_build_object('nullified', m.nullified_by is not null, 'ghost_at', s9_ms(m.ghost_at))
              else '{}'::jsonb end
$$;

-- EmergencyCard (§6.1)
create or replace function public.s9_emergency_card(p_ep uuid) returns jsonb
language sql stable set search_path = public, extensions as $$
  select jsonb_build_object(
           'id', ep.id, 'event_id', ep.event_id, 'seq', e.seq, 'code', ep.code, 'content', ep.content,
           'reward', ep.reward, 'needs_target', ep.needs_target, 'started_at', s9_ms(ep.started_at),
           'ends_at', s9_ms(ep.ends_at), 'status', ep.status,
           'report', case when ep.submitted_at is null then null else jsonb_build_object(
                       'content', ep.report_content, 'submitted_at', s9_ms(ep.submitted_at)) end)
    from s9_emergency_participants ep join s9_emergency_events e on e.id = ep.event_id
   where ep.id = p_ep
$$;

-- Me (§6.1): 요청한 참가자 자신의 비밀 정보만
create or replace function public.s9_view_me(p_room uuid, p_pid uuid, p_now timestamptz) returns jsonb
language plpgsql stable set search_path = public, extensions as $$
declare
  v_pl   s9_players;
  v_role s9_roles;
  v_tgt  jsonb;
  v_cur  uuid;
begin
  select * into v_pl from s9_players where id = p_pid;
  select * into v_role from s9_roles where key = v_pl.job_key;
  select jsonb_build_object('id', tp.id, 'agent_code', tp.agent_code, 'nickname', tp.nickname, 'avatar', tp.avatar)
    into v_tgt
    from s9_targets t join s9_players tp on tp.id = t.target_id
   where t.player_id = p_pid;
  select ep.id into v_cur
    from s9_emergency_participants ep join s9_emergency_events e on e.id = ep.event_id
   where ep.player_id = p_pid and e.status = 'ACTIVE'
   order by e.seq limit 1;

  return jsonb_build_object(
    'id', v_pl.id, 'nickname', v_pl.nickname, 'avatar', v_pl.avatar, 'agent_code', v_pl.agent_code,
    'security_level', 9, 'is_admin', v_pl.is_admin, 'ready', v_pl.is_ready, 'intro_seen', v_pl.intro_seen,
    'job', case when v_role.key is null then null else jsonb_build_object(
             'key', v_role.key, 'name', v_role.name, 'en', v_role.en, 'desc', v_role.description,
             'kind', v_role.kind, 'uses_left', v_pl.job_uses_left, 'max_uses', v_role.uses) end,
    'target', v_tgt,
    'snipes_left', v_pl.snipes_left, 'swaps_left', v_pl.swaps_left,
    'missions', (select coalesce(jsonb_agg(s9_mission_card(m, false) order by m.slot, m.assigned_at, m.seq), '[]'::jsonb)
                   from s9_player_missions m where m.player_id = p_pid),
    'snipes', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', s.id, 'target_id', s.target_id, 'suspicious', s.suspicious, 'guess', s.guess,
                         'evidence', s.evidence, 'created_at', s9_ms(s.created_at)) order by s.created_at, s.id), '[]'::jsonb)
                 from s9_snipes s where s.sniper_id = p_pid),
    'skill_logs', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(l.created_at), 'text', l.result_text)
                                             order by l.created_at, l.seq), '[]'::jsonb)
                     from s9_skill_logs l where l.player_id = p_pid),
    'emergency', case when v_cur is null then null else s9_emergency_card(v_cur) end,
    'emergency_history', (select coalesce(jsonb_agg(s9_emergency_card(ep.id) order by ep.started_at, ep.seq), '[]'::jsonb)
                            from s9_emergency_participants ep
                           where ep.player_id = p_pid and ep.id is distinct from v_cur),
    'prophecy', (select jsonb_build_object('content', em.content, 'limit_min', em.limit_min, 'reward', em.reward)
                   from s9_emergency_missions em where em.code = v_pl.prophecy_code),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(z.at), 'kind', z.kind, 'text', z.text) order by z.id), '[]'::jsonb)
              from (select l.id, l.at, l.kind, l.text from s9_player_logs l
                     where l.player_id = p_pid order by l.id desc limit 200) z),
    'score', (select jsonb_build_object(
                       'approved', coalesce(sum(m.points) filter (where m.status = 'APPROVED'), 0),
                       'pending',  coalesce(sum(m.points) filter (where m.status = 'SUBMITTED'), 0))
                from s9_player_missions m where m.player_id = p_pid));
end $$;

-- Admin (§6.2): 열람 제한 관리자는 players/snipes/emergencies = null
create or replace function public.s9_view_admin(p_room uuid, p_now timestamptz) returns jsonb
language plpgsql stable set search_path = public, extensions as $$
declare
  v_r        s9_rooms;
  v_full     boolean;
  v_total    integer;
  v_reported integer;
  v_inprog   integer;
  v_unopened integer;
  v_ev       s9_emergency_events;
begin
  select * into v_r from s9_rooms where id = p_room;
  v_full := not s9_restricted(v_r.settings, v_r.status);
  select count(*) filter (where status <> 'REPLACED'),
         count(*) filter (where status in ('SUBMITTED', 'APPROVED', 'REJECTED')),
         count(*) filter (where status = 'IN_PROGRESS'),
         count(*) filter (where status = 'ASSIGNED')
    into v_total, v_reported, v_inprog, v_unopened
    from s9_player_missions where room_id = p_room;
  select * into v_ev from s9_emergency_events where room_id = p_room and status = 'ACTIVE' order by seq limit 1;

  return jsonb_build_object(
    'full', v_full,
    'stats', jsonb_build_object(
      'players', (select count(*) from s9_players where room_id = p_room),
      'ready',   (select count(*) from s9_players where room_id = p_room and is_ready),
      'online',  (select count(*) from s9_players where room_id = p_room and p_now - last_seen < interval '75 seconds'),
      'missions_total', v_total, 'missions_reported', v_reported,
      'missions_in_progress', v_inprog, 'missions_unopened', v_unopened,
      'completion_rate', case when v_total = 0 then 0::float8 else v_reported::float8 / v_total end,
      'snipes_total', (select count(*) from s9_snipes where room_id = p_room),
      'skills_used',  (select count(*) from s9_skill_logs where room_id = p_room),
      'emergency', case when v_ev.id is null then null else jsonb_build_object(
                     'seq', v_ev.seq,
                     'participants', (select count(*) from s9_emergency_participants ep where ep.event_id = v_ev.id),
                     'submitted', (select count(*) from s9_emergency_participants ep
                                    where ep.event_id = v_ev.id and ep.status not in ('IN_PROGRESS', 'EXPIRED')),
                     'ends_at', s9_ms(v_ev.ends_at)) end,
      'remaining_ms', case when v_r.status = 'ACTIVE' then greatest(0, s9_ms(v_r.ends_at) - s9_ms(p_now)) end,
      'pending', jsonb_build_object(
        'missions',    (select count(*) from s9_player_missions where room_id = p_room and status = 'SUBMITTED'),
        'emergencies', (select count(*) from s9_emergency_participants where room_id = p_room and status = 'SUBMITTED'),
        'snipes',      (select count(*) from s9_snipes where room_id = p_room and not judged))),
    'missions_pool', case when v_r.status in ('LOBBY', 'READY') then
      (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', rm.id, 'code', rm.code, 'difficulty', rm.difficulty, 'points', rm.points,
                 'content', rm.content, 'needs_target', rm.needs_target, 'min_people', rm.min_people,
                 'category', rm.category, 'keyword', rm.keyword, 'tags', to_jsonb(rm.tags),
                 'consent', rm.consent, 'word_type', rm.word_type, 'active', rm.active)
               order by rm.sort_order, rm.code), '[]'::jsonb)
         from s9_room_missions rm where rm.room_id = p_room) end,
    'players', case when v_full then
      (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', x.id, 'nickname', x.nickname, 'avatar', x.avatar, 'agent_code', x.agent_code,
                 'is_admin', x.is_admin, 'ready', x.is_ready,
                 'online', coalesce(p_now - x.last_seen < interval '75 seconds', false),
                 'job', (select jsonb_build_object('key', ro.key, 'name', ro.name, 'en', ro.en)
                           from s9_roles ro where ro.key = x.job_key),
                 'job_uses_left', x.job_uses_left,
                 'target_id', (select t.target_id from s9_targets t where t.player_id = x.id),
                 'snipes_left', x.snipes_left, 'swaps_left', x.swaps_left,
                 'missions', (select coalesce(jsonb_agg(s9_mission_card(m, true) order by m.slot, m.assigned_at, m.seq), '[]'::jsonb)
                                from s9_player_missions m where m.player_id = x.id),
                 'skill_logs', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(l.created_at), 'text', l.result_text)
                                                          order by l.created_at, l.seq), '[]'::jsonb)
                                  from s9_skill_logs l where l.player_id = x.id),
                 'log', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(z.at), 'kind', z.kind, 'text', z.text)
                                                   order by z.id), '[]'::jsonb)
                           from (select l.id, l.at, l.kind, l.text from s9_player_logs l
                                  where l.player_id = x.id order by l.id desc limit 200) z))
               order by x.joined_at, x.join_seq), '[]'::jsonb)
         from s9_players x where x.room_id = p_room) end,
    'snipes', case when v_full then
      (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', s.id, 'sniper_id', s.sniper_id, 'target_id', s.target_id, 'suspicious', s.suspicious,
                 'guess', s.guess, 'evidence', s.evidence, 'created_at', s9_ms(s.created_at),
                 'judged', s.judged, 'matched_pm_id', s.matched_pm_id)
               order by s.created_at, s.id), '[]'::jsonb)
         from s9_snipes s where s.room_id = p_room) end,
    'emergencies', case when v_full then
      (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', e.id, 'seq', e.seq, 'status', e.status, 'scheduled_at', s9_ms(e.scheduled_at),
                 'started_at', s9_ms(e.started_at), 'ends_at', s9_ms(e.ends_at), 'triggered_by', e.triggered_by,
                 'participants', (select coalesce(jsonb_agg(jsonb_build_object(
                                           'id', ep.id, 'player_id', ep.player_id, 'code', ep.code,
                                           'content', ep.content, 'reward', ep.reward, 'ends_at', s9_ms(ep.ends_at),
                                           'status', ep.status,
                                           'report', case when ep.submitted_at is null then null else jsonb_build_object(
                                                       'content', ep.report_content, 'submitted_at', s9_ms(ep.submitted_at)) end)
                                         order by ep.seq), '[]'::jsonb)
                                    from s9_emergency_participants ep where ep.event_id = e.id))
               order by e.seq), '[]'::jsonb)
         from s9_emergency_events e where e.room_id = p_room) end);
end $$;

-- 전체 state 뷰 (§6). role 별로 me/admin 중 하나만 채운다. results 는 FINISHED 일 때 모두에게
create or replace function public.s9_view(p_room uuid, p_now timestamptz, p_role text, p_pid uuid) returns jsonb
language plpgsql stable set search_path = public, extensions as $$
declare
  v_r  s9_rooms;
  v_ev s9_emergency_events;
begin
  select * into v_r from s9_rooms where id = p_room;
  select * into v_ev from s9_emergency_events where room_id = p_room and status = 'ACTIVE' order by seq limit 1;
  return jsonb_build_object(
    'ok', true,
    'server_now', s9_ms(p_now),
    'room', jsonb_build_object(
      'code', v_r.room_code, 'name', v_r.room_name, 'status', v_r.status,
      'created_at', s9_ms(v_r.created_at), 'started_at', s9_ms(v_r.started_at),
      'ends_at', s9_ms(v_r.ends_at), 'ended_at', s9_ms(v_r.ended_at), 'settings', v_r.settings),
    'roster', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', x.id, 'nickname', x.nickname, 'avatar', x.avatar, 'ready', x.is_ready,
                         'is_admin', x.is_admin,
                         'agent_code', case when v_r.started_at is not null then x.agent_code end,
                         'online', coalesce(p_now - x.last_seen < interval '75 seconds', false))
                       order by x.joined_at, x.join_seq), '[]'::jsonb)
                 from s9_players x where x.room_id = p_room),
    'notices', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(z.at), 'kind', z.kind, 'text', z.text) order by z.id), '[]'::jsonb)
                  from (select n.id, n.at, n.kind, n.text from s9_notices n
                         where n.room_id = p_room order by n.id desc limit 30) z),
    'emergency', case when v_ev.id is null then null else jsonb_build_object(
                   'id', v_ev.id, 'seq', v_ev.seq, 'started_at', s9_ms(v_ev.started_at), 'ends_at', s9_ms(v_ev.ends_at)) end,
    'emergency_used', (select count(*) from s9_emergency_events e
                        where e.room_id = p_room and e.status in ('ACTIVE', 'CLOSED')),
    'emergency_total', case when s9_bool(v_r.settings -> 'emergency_on', false)
                            then s9_int(v_r.settings -> 'emergency_count', 0, 10, 0) else 0 end,
    'role', p_role,
    'me', case when p_role = 'player' then s9_view_me(p_room, p_pid, p_now) end,
    'admin', case when p_role = 'admin' then s9_view_admin(p_room, p_now) end,
    'results', case when v_r.status = 'FINISHED' then v_r.results end);
end $$;


-- =============================================================================
-- 4. Ops — room & auth (§5.1)
-- =============================================================================

-- create_room: 방 생성 + 미션 풀 복사 + 관리자 토큰 발급
create or replace function public.s9_op_create_room(p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_name  text := s9_text(p_in -> 'name', 1, 30, '작전명');
  v_pw    text := s9_str(p_in -> 'admin_password');
  v_set   jsonb;
  v_code  text;
  v_room  uuid;
  v_admin text := s9_new_token();
  i       integer;
begin
  if char_length(v_pw) < 4 or char_length(v_pw) > 30 then
    raise exception '관리자 비밀번호는 4~30자로 입력하세요.' using errcode = 'P0001';
  end if;
  v_set := s9_settings_norm(p_in -> 'settings', null);

  for i in 1..30 loop
    v_code := s9_new_room_code();
    begin
      insert into s9_rooms (room_code, room_name, status, settings, admin_password_hash, admin_token_hash, created_at)
      values (v_code, v_name, 'LOBBY', v_set, crypt(v_pw, gen_salt('bf')), s9_hash(v_admin), p_now)
      returning id into v_room;
      exit;
    exception when unique_violation then
      v_room := null;
    end;
  end loop;
  if v_room is null then
    raise exception '작전 코드를 만들지 못했습니다. 다시 시도하세요.' using errcode = 'P0001';
  end if;

  insert into s9_room_missions (room_id, code, difficulty, points, content, needs_target, min_people,
                                category, keyword, tags, consent, word_type, active, sort_order)
  select v_room, m.code, m.difficulty, m.points, m.content, m.needs_target, m.min_people,
         m.category, m.keyword, m.tags, m.consent, m.word_type, m.active, m.sort_order
    from s9_missions m;

  insert into s9_signals (room_id, room_code, version, status, updated_at) values (v_room, v_code, 1, 'LOBBY', p_now);
  perform s9_notice(v_room, p_now, 'system', '작전 개설');
  return jsonb_build_object('ok', true, 'room', v_code, 'admin', v_admin);
end $$;

-- admin_login: 비밀번호 확인 후 새 관리자 토큰 (이전 토큰 무효)
create or replace function public.s9_op_admin_login(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r     s9_rooms;
  v_admin text := s9_new_token();
begin
  select * into v_r from s9_rooms where id = p_room for no key update;
  if v_r.admin_password_hash <> crypt(s9_str(p_in -> 'password'), v_r.admin_password_hash) then
    raise exception '관리자 인증에 실패했습니다.' using errcode = 'P0001';
  end if;
  update s9_rooms set admin_token_hash = s9_hash(v_admin) where id = p_room;
  return jsonb_build_object('ok', true, 'admin', v_admin);
end $$;

-- join: LOBBY 에서 참가 (닉네임 중복·정원·관리자 참가 규칙). 방 행을 잠가 정원 초과를 막는다
create or replace function public.s9_op_join(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r      s9_rooms;
  v_nick   text;
  v_avatar text;
  v_code   text;
  v_token  text := s9_new_token();
  v_admin  boolean := false;
  v_id     uuid;
begin
  select * into v_r from s9_rooms where id = p_room for no key update;
  if v_r.status <> 'LOBBY' then
    raise exception '참가 모집이 마감되었습니다.' using errcode = 'P0001';
  end if;
  v_nick := regexp_replace(regexp_replace(s9_str(p_in -> 'nickname'), '\s+', ' ', 'g'), '^\s+|\s+$', '', 'g');
  if v_nick = '' or char_length(v_nick) > 12 then
    raise exception '닉네임은 1~12자로 입력하세요.' using errcode = 'P0001';
  end if;
  if exists (select 1 from s9_players where room_id = p_room and lower(nickname) = lower(v_nick)) then
    raise exception '이미 사용 중인 닉네임입니다.' using errcode = 'P0001';
  end if;
  if (select count(*) from s9_players where room_id = p_room) >= s9_int(v_r.settings -> 'max_players', 4, 20, 9) then
    raise exception '정원이 가득 찼습니다.' using errcode = 'P0001';
  end if;
  if s9_bool(p_in -> 'admin', false) then
    if not s9_admin_ok(v_r.admin_token_hash, p_in -> 'admin') then
      raise exception '관리자 권한이 없습니다.' using errcode = 'P0001';
    end if;
    if not s9_bool(v_r.settings -> 'admin_plays', false) then
      raise exception '관리자 참가가 꺼져 있습니다.' using errcode = 'P0001';
    end if;
    if exists (select 1 from s9_players where room_id = p_room and is_admin) then
      raise exception '관리자 요원이 이미 등록되어 있습니다.' using errcode = 'P0001';
    end if;
    v_admin := true;
  end if;
  v_avatar := case when s9_str(p_in -> 'avatar') ~ '^a([1-9]|1[0-2])$' then s9_str(p_in -> 'avatar') else 'a1' end;
  -- optional user-chosen pin (4–6 digits) is honoured like the offline engine; otherwise 6 random digits
  v_code := case when s9_str(p_in -> 'pin') ~ '^[0-9]{4,6}$' then s9_str(p_in -> 'pin') else s9_new_recovery_code() end;

  insert into s9_players (room_id, nickname, avatar, session_hash, recovery_hash, is_admin, joined_at, last_seen)
  values (p_room, v_nick, v_avatar, s9_hash(v_token), crypt(v_code, gen_salt('bf')), v_admin, p_now, p_now)
  returning id into v_id;
  perform s9_log(p_room, v_id, p_now, 'system', '요원 등록 완료');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true, 'token', v_token, 'recovery_code', v_code, 'player_id', v_id);
end $$;

-- recover: 닉네임 + 복구 코드로 새 세션 토큰. 5회 실패 → 10분 잠금 (실패 횟수는 커밋되어야 함)
create or replace function public.s9_op_recover(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_pl    s9_players;
  v_nick  text;
  v_code  text;
  v_token text;
begin
  v_nick := regexp_replace(regexp_replace(s9_str(p_in -> 'nickname'), '\s+', ' ', 'g'), '^\s+|\s+$', '', 'g');
  select * into v_pl from s9_players
   where room_id = p_room and lower(nickname) = lower(v_nick)
   for no key update;
  if v_pl.id is not null and v_pl.locked_until > p_now then
    raise exception '인증 시도가 너무 많습니다. 잠시 후 다시 시도하세요.' using errcode = 'P0001';
  end if;
  v_code := regexp_replace(s9_str(p_in -> 'recovery_code'), '^\s+|\s+$', '', 'g');
  if v_pl.id is null then
    raise exception '닉네임 또는 인증 코드가 올바르지 않습니다.' using errcode = 'P0001';
  end if;
  if v_pl.recovery_hash <> crypt(v_code, v_pl.recovery_hash) then
    update s9_players
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until    = case when failed_attempts + 1 >= 5 then p_now + interval '10 minutes' else locked_until end
     where id = v_pl.id;
    -- Not a RAISE: the counter must be committed. PostgREST turns this into
    -- HTTP 400 with body {"message": ...}, exactly like a raised P0001 error.
    perform set_config('response.status', '400', true);
    return jsonb_build_object('ok', false, 'code', 'P0001', 'details', null, 'hint', null,
                              'message', '닉네임 또는 인증 코드가 올바르지 않습니다.');
  end if;
  v_token := s9_new_token();
  update s9_players
     set session_hash = s9_hash(v_token), failed_attempts = 0, locked_until = null, last_seen = p_now
   where id = v_pl.id;
  return jsonb_build_object('ok', true, 'token', v_token, 'player_id', v_pl.id);
end $$;

-- state: 역할 결정 (as/admin/token) 후 뷰 반환. 요청자 last_seen=now (signal 은 올리지 않음)
create or replace function public.s9_op_state(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_hash  text;
  v_admin boolean;
  v_pid   uuid;
  v_role  text;
begin
  select admin_token_hash into v_hash from s9_rooms where id = p_room;
  v_admin := s9_admin_ok(v_hash, p_in -> 'admin');
  v_pid := s9_player_by_token(p_room, p_in -> 'token');
  if s9_str(p_in -> 'as') = 'admin' and v_admin then v_role := 'admin';
  elsif v_pid is not null then v_role := 'player';
  elsif v_admin then v_role := 'admin';
  else v_role := 'guest';
  end if;
  if v_pid is not null then
    update s9_players set last_seen = p_now where id = v_pid;
  end if;
  return s9_view(p_room, p_now, v_role, v_pid);
end $$;

-- photo: 사진 dataURL. 본인 / 전체 열람 관리자 / FINISHED 이후 누구나
create or replace function public.s9_op_photo(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql stable set search_path = public, extensions as $$
declare
  v_r  s9_rooms;
  v_pm s9_player_missions;
  v_me uuid;
begin
  select * into v_r from s9_rooms where id = p_room;
  select * into v_pm from s9_player_missions where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'pm_id'));
  if v_pm.id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  v_me := s9_player_by_token(p_room, p_in -> 'token');
  if not ((v_me is not null and v_me = v_pm.player_id)
          or (s9_admin_ok(v_r.admin_token_hash, p_in -> 'admin') and not s9_restricted(v_r.settings, v_r.status))
          or v_r.status = 'FINISHED') then
    raise exception '열람 권한이 없습니다.' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true, 'photo', v_pm.photo_data);
end $$;


-- =============================================================================
-- 5. Ops — player actions (§5.2, §8)
-- =============================================================================

-- set_ready: LOBBY 에서 준비 상태 변경
create or replace function public.s9_op_set_ready(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_room_share(p_room);
  v_pl s9_players := s9_auth_player(p_room, p_in);
begin
  if v_r.status <> 'LOBBY' then
    raise exception '참가 모집 중에만 바꿀 수 있습니다.' using errcode = 'P0001';
  end if;
  update s9_players set is_ready = s9_bool(p_in -> 'ready', false), last_seen = p_now where id = v_pl.id;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- seen_intro: 요원 발급 연출을 본 것으로 표시 (공개 상태 변화 없음 → signal 안 올림)
create or replace function public.s9_op_seen_intro(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_pl s9_players := s9_auth_player(p_room, p_in);
begin
  update s9_players set intro_seen = true where id = v_pl.id;
  return jsonb_build_object('ok', true);
end $$;

-- open_mission: ASSIGNED → IN_PROGRESS (그 외 상태는 변화 없이 성공)
create or replace function public.s9_op_open_mission(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_room_share(p_room);
  v_pl s9_players := s9_auth_player(p_room, p_in);
  v_pm s9_player_missions;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  select * into v_pm from s9_player_missions
   where id = s9_uuid(s9_str(p_in -> 'pm_id')) and player_id = v_pl.id for no key update;
  if v_pm.id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_pm.status = 'ASSIGNED' then
    update s9_player_missions set status = 'IN_PROGRESS', opened_at = p_now where id = v_pm.id;
    perform s9_log(p_room, v_pl.id, p_now, 'mission', format('미션 #%s 기밀문서 개봉', v_pm.slot));
    perform s9_bump(p_room, p_now);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- report_mission: 성공 보고 (→ SUBMITTED). related/witness 는 같은 방 다른 참가자만 남긴다
create or replace function public.s9_op_report_mission(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r       s9_rooms := s9_room_share(p_room);
  v_pl      s9_players := s9_auth_player(p_room, p_in);
  v_pm      s9_player_missions;
  v_content text;
  v_num     numeric;
  v_perf    timestamptz;
  v_rel     uuid[];
  v_wit     uuid;
  v_photo   text;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  select * into v_pm from s9_player_missions
   where id = s9_uuid(s9_str(p_in -> 'pm_id')) and player_id = v_pl.id for no key update;
  if v_pm.id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_pm.status not in ('ASSIGNED', 'IN_PROGRESS') then
    raise exception '이미 보고했거나 수행할 수 없는 미션입니다.' using errcode = 'P0001';
  end if;
  v_content := s9_text(p_in -> 'content', 1, 500, '수행 내용');

  -- performed_at: 없으면 now, [started_at-60s, now+60s] 로 보정
  v_num := s9_num(p_in -> 'performed_at');
  v_perf := case when v_num is null or v_num = 0 or abs(v_num) > 9e15 then p_now else s9_ts(floor(v_num)::bigint) end;
  v_perf := greatest(v_r.started_at - interval '60 seconds', least(p_now + interval '60 seconds', v_perf));

  -- related: 같은 방의 다른 참가자만 (중복 제거, 순서 유지)
  v_rel := array(
    select x.id from (
      select distinct on (s9_uuid(e.v)) s9_uuid(e.v) as id, e.ord
        from jsonb_array_elements_text(case when jsonb_typeof(p_in -> 'related') = 'array'
                                            then p_in -> 'related' else '[]'::jsonb end) with ordinality as e(v, ord)
       where s9_uuid(e.v) is not null
       order by s9_uuid(e.v), e.ord) x
    join s9_players pp on pp.id = x.id and pp.room_id = p_room and pp.id <> v_pl.id
    order by x.ord);
  -- witness: 같은 방의 다른 참가자가 아니면 null
  select pp.id into v_wit from s9_players pp
   where pp.room_id = p_room and pp.id <> v_pl.id
     and pp.id = s9_uuid(case when jsonb_typeof(p_in -> 'witness') = 'string' then p_in ->> 'witness' end);
  -- photo: data:image/… , 400000자 이하
  if s9_bool(p_in -> 'photo', false) then
    if jsonb_typeof(p_in -> 'photo') <> 'string'
       or left(p_in ->> 'photo', 11) <> 'data:image/'
       or char_length(p_in ->> 'photo') > 400000 then
      raise exception '사진 형식이나 크기가 올바르지 않습니다.' using errcode = 'P0001';
    end if;
    v_photo := p_in ->> 'photo';
  end if;

  update s9_player_missions
     set status = 'SUBMITTED', submitted_at = p_now, report_content = v_content, performed_at = v_perf,
         related_ids = coalesce(v_rel, '{}'), witness_id = v_wit, photo_data = v_photo
   where id = v_pm.id;
  perform s9_log(p_room, v_pl.id, p_now, 'mission', format('미션 #%s 성공 보고', v_pm.slot));
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- replace_mission: 교체권 1개로 같은 난이도의 새 미션 (이 참가자가 한 번이라도 받은 코드 제외)
create or replace function public.s9_op_replace_mission(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r    s9_rooms := s9_room_share(p_room);
  v_pl   s9_players := s9_auth_player(p_room, p_in);
  v_pm   s9_player_missions;
  v_rm   s9_room_missions;
  v_n    integer;
  v_word text;
  v_new  uuid;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  select * into v_pm from s9_player_missions
   where id = s9_uuid(s9_str(p_in -> 'pm_id')) and player_id = v_pl.id for no key update;
  if v_pm.id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_pl.swaps_left <= 0 then
    raise exception '미션 교체권이 없습니다.' using errcode = 'P0001';
  end if;
  if v_pm.status not in ('ASSIGNED', 'IN_PROGRESS') then
    raise exception '이미 보고했거나 교체할 수 없는 미션입니다.' using errcode = 'P0001';
  end if;
  if v_pm.is_double or v_pm.ghost_at is not null then
    raise exception '특수 능력이 적용된 미션은 교체할 수 없습니다.' using errcode = 'P0001';
  end if;

  select count(*) into v_n from s9_players where room_id = p_room;
  -- §7 점수: global_use*100 + (내 다른 미션과 같은 category 40) + global_cat_use*3 + random*10
  -- (global counters = REPLACED 가 아닌 모든 배정, 교체 대상 포함 — engine.js 와 동일)
  select rm.* into v_rm
    from s9_room_missions rm
   where rm.room_id = p_room and rm.active and rm.difficulty = v_pm.difficulty
     and s9_pool_ok(rm.min_people, rm.tags, v_n, v_r.settings -> 'ctx')
     and rm.code not in (select x.code from s9_player_missions x where x.player_id = v_pl.id)
   order by (select count(*) from s9_player_missions x
              where x.room_id = p_room and x.status <> 'REPLACED' and x.code = rm.code) * 100
          + (case when exists (select 1 from s9_player_missions x
                                where x.player_id = v_pl.id and x.status <> 'REPLACED' and x.id <> v_pm.id
                                  and x.category = rm.category) then 40 else 0 end)
          + (select count(*) from s9_player_missions x
              where x.room_id = p_room and x.status <> 'REPLACED' and x.category = rm.category) * 3
          + random() * 10
   limit 1;
  if v_rm.id is null then
    raise exception '교체 가능한 미션이 없습니다.' using errcode = 'P0001';
  end if;
  if v_rm.word_type is not null then
    select w.word into v_word from s9_words w where w.word_type = v_rm.word_type order by random() limit 1;
  end if;

  update s9_player_missions set status = 'REPLACED', replaced_at = p_now where id = v_pm.id;
  insert into s9_player_missions (room_id, player_id, room_mission_id, slot, code, difficulty, points, content,
                                  needs_target, consent, category, keyword, word, status, assigned_at)
  values (p_room, v_pl.id, v_rm.id, v_pm.slot, v_rm.code, v_rm.difficulty, v_rm.points, v_rm.content,
          v_rm.needs_target, v_rm.consent, v_rm.category, v_rm.keyword, v_word, 'ASSIGNED', p_now)
  returning id into v_new;
  update s9_players set swaps_left = swaps_left - 1, last_seen = p_now where id = v_pl.id;
  perform s9_log(p_room, v_pl.id, p_now, 'mission', format('미션 #%s 교체 — 새 기밀문서 수령', v_pm.slot));
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true, 'pm_id', v_new);
end $$;

-- snipe: 저격 제출 (결과 비공개). request_id 가 같으면 이전 결과 반환, 차감 없음
create or replace function public.s9_op_snipe(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r     s9_rooms := s9_room_share(p_room);
  v_pl    s9_players := s9_auth_player(p_room, p_in);
  v_rid   text := left(s9_str(p_in -> 'request_id'), 80);
  v_prev  uuid;
  v_tg    s9_players;
  v_sus   text;
  v_guess text;
  v_evid  text;
  v_id    uuid;
begin
  if v_r.status in ('REVIEW', 'FINISHED') then
    raise exception '게임이 종료되어 저격할 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  if v_rid <> '' then
    select id into v_prev from s9_snipes where sniper_id = v_pl.id and request_id = v_rid;
    if v_prev is not null then
      return jsonb_build_object('ok', true, 'snipe_id', v_prev, 'duplicate', true);
    end if;
  end if;
  if s9_str(p_in -> 'target') = v_pl.id::text then
    raise exception '자기 자신은 저격할 수 없습니다.' using errcode = 'P0001';
  end if;
  select * into v_tg from s9_players where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'target'));
  if v_tg.id is null then
    raise exception '저격 대상을 선택하세요.' using errcode = 'P0001';
  end if;
  if v_tg.id = v_pl.id then
    raise exception '자기 자신은 저격할 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_pl.snipes_left <= 0 then
    raise exception '남은 저격권이 없습니다.' using errcode = 'P0001';
  end if;
  v_sus   := s9_text(p_in -> 'suspicious', 1, 300, '의심 행동');
  v_guess := s9_text(p_in -> 'guess',      1, 300, '예상 미션');
  v_evid  := s9_text(p_in -> 'evidence',   0, 300, '저격 근거');

  insert into s9_snipes (room_id, sniper_id, target_id, suspicious, guess, evidence, request_id, created_at)
  values (p_room, v_pl.id, v_tg.id, v_sus, v_guess, v_evid,
          case when v_rid <> '' then v_rid else gen_random_uuid()::text end, p_now)
  returning id into v_id;
  update s9_players set snipes_left = snipes_left - 1, last_seen = p_now where id = v_pl.id;
  perform s9_log(p_room, v_pl.id, p_now, 'snipe', format('AGENT %s 저격 제출', v_tg.agent_code));
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true, 'snipe_id', v_id);
end $$;

-- use_skill: 비밀 직업 능력 (§8). request_id 가 같으면 이전 결과 반환, 차감 없음
create or replace function public.s9_op_use_skill(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r     s9_rooms := s9_room_share(p_room);
  v_pl    s9_players := s9_auth_player(p_room, p_in);
  v_rid   text := left(s9_str(p_in -> 'request_id'), 80);
  v_prev  text;
  v_role  s9_roles;
  v_tg    s9_players;
  v_pm    s9_player_missions;
  v_tpm   uuid;
  v_em    s9_emergency_missions;
  v_n     integer;
  v_text  text;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  if v_rid <> '' then
    select result_text into v_prev from s9_skill_logs where player_id = v_pl.id and request_id = v_rid;
    if v_prev is not null then
      return jsonb_build_object('ok', true, 'result', v_prev, 'duplicate', true);
    end if;
  end if;
  if v_pl.job_key is null then
    raise exception '비밀 직업이 없습니다.' using errcode = 'P0001';
  end if;
  select * into v_role from s9_roles where key = v_pl.job_key;
  if v_role.kind = 'auto' then
    raise exception '자동으로 발동되는 능력입니다.' using errcode = 'P0001';
  end if;
  if v_pl.job_uses_left <= 0 then
    raise exception '이미 사용한 능력입니다.' using errcode = 'P0001';
  end if;
  if v_role.kind = 'player' then
    select * into v_tg from s9_players where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'target'));
    if v_tg.id is null then
      raise exception '대상을 선택하세요.' using errcode = 'P0001';
    end if;
    if v_tg.id = v_pl.id then
      raise exception '자기 자신에게는 쓸 수 없습니다.' using errcode = 'P0001';
    end if;
  elsif v_role.kind = 'mission' then
    if not s9_bool(p_in -> 'pm_id', false) then
      raise exception '대상을 선택하세요.' using errcode = 'P0001';
    end if;
    select * into v_pm from s9_player_missions
     where id = s9_uuid(s9_str(p_in -> 'pm_id')) and player_id = v_pl.id for no key update;
    if v_pm.id is null then
      raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
    end if;
    v_tpm := v_pm.id;
  end if;

  case v_pl.job_key
    when 'ASSASSIN' then
      -- 서버가 랜덤으로 1개: REPLACED/EXPIRED 가 아니고 아직 무효화되지 않은 미션
      select * into v_pm from s9_player_missions
       where player_id = v_tg.id and status not in ('REPLACED', 'EXPIRED') and nullified_by is null
       order by random() limit 1
       for no key update;
      if v_pm.id is null then
        raise exception '무효화할 미션이 없습니다.' using errcode = 'P0001';
      end if;
      update s9_player_missions set nullified_by = v_pl.id, nullified_at = p_now where id = v_pm.id;
      v_tpm := v_pm.id;
      v_text := format('AGENT %s의 미션 하나에 암살 표식을 남겼습니다. 결과는 최종 공개 때 반영됩니다.', v_tg.agent_code);
    when 'DETECTIVE' then
      select * into v_pm from s9_player_missions
       where player_id = v_tg.id and status in ('ASSIGNED', 'IN_PROGRESS', 'SUBMITTED')
       order by random() limit 1;
      if v_pm.id is null then
        raise exception '확인할 미션이 없습니다.' using errcode = 'P0001';
      end if;
      v_tpm := v_pm.id;
      v_text := format('AGENT %s의 미션 키워드: 「%s」', v_tg.agent_code, coalesce(nullif(v_pm.keyword, ''), '???'));
    when 'THIEF' then
      update s9_players set thief_target_id = v_tg.id where id = v_pl.id;
      v_text := format('AGENT %s를 표적으로 지정했습니다. 결과는 최종 공개 때 반영됩니다.', v_tg.agent_code);
    when 'PROPHET' then
      if not exists (select 1 from s9_emergency_events where room_id = p_room and status = 'SCHEDULED') then
        raise exception '예언할 돌발 미션이 없습니다.' using errcode = 'P0001';
      end if;
      select count(*) into v_n from s9_players where room_id = p_room;
      v_em := s9_pick_emergency(v_pl.id, '{}'::text[], v_n, v_r.settings -> 'ctx');
      if v_em.code is null then
        raise exception '예언할 돌발 미션이 없습니다.' using errcode = 'P0001';
      end if;
      update s9_players set prophecy_code = v_em.code where id = v_pl.id;
      v_text := format('다음 돌발 미션: 「%s」 (제한 %s분, +%s)', v_em.content, v_em.limit_min, v_em.reward);
    when 'DOUBLE' then
      if v_pm.status not in ('ASSIGNED', 'IN_PROGRESS') then
        raise exception '성공 보고 전 미션만 지정할 수 있습니다.' using errcode = 'P0001';
      end if;
      update s9_player_missions set is_double = true where id = v_pm.id;
      v_text := format('미션 #%s 점수 2배 적용 대기', v_pm.slot);
    when 'HACKER' then
      update s9_players set swaps_left = swaps_left + 1 where id = v_pl.id;
      v_text := '미션 교체권 +1';
    when 'SNIPER' then
      update s9_players set snipes_left = snipes_left + 1 where id = v_pl.id;
      v_text := '저격권 +1';
    when 'GHOST' then
      if v_pm.status in ('REPLACED', 'EXPIRED') then
        raise exception '지정할 수 없는 미션입니다.' using errcode = 'P0001';
      end if;
      update s9_player_missions set ghost_at = p_now where id = v_pm.id;
      v_text := format('미션 #%s 유령 위장 완료', v_pm.slot);
    else
      raise exception '알 수 없는 능력입니다.' using errcode = 'P0001';
  end case;

  update s9_players set job_uses_left = job_uses_left - 1, last_seen = p_now where id = v_pl.id;
  insert into s9_skill_logs (room_id, player_id, skill, target_player, target_pm, result_text, request_id, created_at)
  values (p_room, v_pl.id, v_pl.job_key, v_tg.id, v_tpm, v_text,
          case when v_rid <> '' then v_rid else gen_random_uuid()::text end, p_now);
  perform s9_log(p_room, v_pl.id, p_now, 'skill', format('%s 능력 사용', v_role.name));
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true, 'result', v_text);
end $$;

-- report_emergency: 내 돌발 지령 보고 (제한 시간 안, IN_PROGRESS 만)
create or replace function public.s9_op_report_emergency(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r       s9_rooms := s9_room_share(p_room);
  v_pl      s9_players := s9_auth_player(p_room, p_in);
  v_ep      s9_emergency_participants;
  v_content text;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  select * into v_ep from s9_emergency_participants
   where id = s9_uuid(s9_str(p_in -> 'ep_id')) and player_id = v_pl.id for no key update;
  if v_ep.id is null then
    raise exception '돌발 미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_ep.status <> 'IN_PROGRESS' or p_now >= v_ep.ends_at then
    raise exception '제한 시간이 종료되었습니다.' using errcode = 'P0001';
  end if;
  v_content := s9_text(p_in -> 'content', 1, 300, '수행 내용');
  update s9_emergency_participants
     set status = 'SUBMITTED', report_content = v_content, submitted_at = p_now
   where id = v_ep.id;
  perform s9_log(p_room, v_pl.id, p_now, 'emergency', '긴급 지령 성공 보고');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;


-- =============================================================================
-- 6. Ops — admin (§5.3)
-- =============================================================================

-- admin_lock: LOBBY → READY (4명 이상, 전원 준비)
create or replace function public.s9_op_admin_lock(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
begin
  if v_r.status <> 'LOBBY' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  if (select count(*) from s9_players where room_id = p_room) < 4 then
    raise exception '최소 4명이 필요합니다.' using errcode = 'P0001';
  end if;
  if exists (select 1 from s9_players where room_id = p_room and not is_ready) then
    raise exception '모든 요원이 준비 완료해야 합니다.' using errcode = 'P0001';
  end if;
  update s9_rooms set status = 'READY' where id = p_room;
  perform s9_notice(p_room, p_now, 'phase', '참가 마감 — 작전 개시 대기');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_unlock: READY → LOBBY
create or replace function public.s9_op_admin_unlock(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
begin
  if v_r.status <> 'READY' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  update s9_rooms set status = 'LOBBY' where id = p_room;
  perform s9_notice(p_room, p_now, 'phase', '참가 모집 재개');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_kick: LOBBY/READY 에서 참가자 제거 (READY 에서 4명 미만 → LOBBY)
create or replace function public.s9_op_admin_kick(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_id uuid;
begin
  if v_r.status not in ('LOBBY', 'READY') then
    raise exception '게임 시작 후에는 참가자를 제거할 수 없습니다.' using errcode = 'P0001';
  end if;
  delete from s9_players where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'player_id')) returning id into v_id;
  if v_id is null then
    raise exception '참가자를 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_r.status = 'READY' and (select count(*) from s9_players where room_id = p_room) < 4 then
    update s9_rooms set status = 'LOBBY' where id = p_room;
  end if;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_settings: 부분 설정 변경 (admin_plays 무시, max_players >= 현재 인원)
create or replace function public.s9_op_admin_settings(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_x  jsonb;
  v_ns jsonb;
begin
  if v_r.status not in ('LOBBY', 'READY') then
    raise exception '게임 시작 전에만 설정을 바꿀 수 있습니다.' using errcode = 'P0001';
  end if;
  v_x := case when jsonb_typeof(p_in -> 'settings') = 'object' then (p_in -> 'settings') - 'admin_plays' else '{}'::jsonb end;
  v_ns := jsonb_set(s9_settings_norm(v_x, v_r.settings), '{admin_plays}',
                    to_jsonb(s9_bool(v_r.settings -> 'admin_plays', false)));
  if (v_ns ->> 'max_players')::integer < (select count(*) from s9_players where room_id = p_room) then
    raise exception '현재 인원보다 적게 설정할 수 없습니다.' using errcode = 'P0001';
  end if;
  update s9_rooms set settings = v_ns where id = p_room;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_mission_upsert: 방 미션 풀 추가/수정 (새 미션은 C01, C02 …, points = difficulty*100)
create or replace function public.s9_op_admin_mission_upsert(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r       s9_rooms := s9_auth_admin(p_room, p_in);
  m         jsonb;
  v_d       integer;
  v_tags    text[];
  v_content text;
  v_target  boolean;
  v_min     integer;
  v_kw      text;
  v_active  boolean;
  v_id      uuid;
  v_k       integer := 1;
  v_code    text;
begin
  if v_r.status not in ('LOBBY', 'READY') then
    raise exception '게임 시작 전에만 미션을 편집할 수 있습니다.' using errcode = 'P0001';
  end if;
  m := case when jsonb_typeof(p_in -> 'mission') = 'object' then p_in -> 'mission' else '{}'::jsonb end;
  v_d := s9_int(m -> 'difficulty', 1, 3, 1);
  v_tags := array(
    select e.j #>> '{}'
      from jsonb_array_elements(case when jsonb_typeof(m -> 'tags') = 'array' then m -> 'tags' else '[]'::jsonb end)
           with ordinality as e(j, ord)
     where jsonb_typeof(e.j) = 'string' and (e.j #>> '{}') in ('food', 'song', 'photo', 'touch')
     order by e.ord);
  v_content := s9_text(m -> 'content', 2, 120, '미션 내용');
  v_target  := s9_bool(m -> 'needs_target', false);
  v_min     := s9_int(m -> 'min_people', 1, 19, 1);
  v_kw      := s9_text(m -> 'keyword', 0, 20, '키워드');
  v_active  := case when m ? 'active' then s9_bool(m -> 'active', false) else true end;

  if s9_bool(m -> 'id', false) then
    update s9_room_missions
       set difficulty = v_d, points = v_d * 100, content = v_content, needs_target = v_target,
           min_people = v_min, tags = v_tags, consent = 'touch' = any (v_tags), keyword = v_kw, active = v_active
     where room_id = p_room and id = s9_uuid(s9_str(m -> 'id'))
     returning id into v_id;
    if v_id is null then
      raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
    end if;
  else
    loop
      v_code := 'C' || case when v_k < 10 then '0' || v_k::text else v_k::text end;
      exit when not exists (select 1 from s9_room_missions where room_id = p_room and code = v_code);
      v_k := v_k + 1;
    end loop;
    insert into s9_room_missions (room_id, code, difficulty, points, content, needs_target, min_people,
                                  category, keyword, tags, consent, word_type, active, sort_order)
    values (p_room, v_code, v_d, v_d * 100, v_content, v_target, v_min, 'custom', v_kw, v_tags,
            'touch' = any (v_tags), null, v_active,
            coalesce((select max(sort_order) from s9_room_missions where room_id = p_room), 0) + 1);
  end if;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_mission_delete: 방 미션 풀에서 삭제
create or replace function public.s9_op_admin_mission_delete(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_id uuid;
begin
  if v_r.status not in ('LOBBY', 'READY') then
    raise exception '게임 시작 전에만 미션을 편집할 수 있습니다.' using errcode = 'P0001';
  end if;
  delete from s9_room_missions where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'id')) returning id into v_id;
  if v_id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_start: §7 시작 알고리즘 (하나의 트랜잭션). 요원 코드·타깃·직업 덱은 Fisher–Yates
create or replace function public.s9_op_admin_start(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r      s9_rooms := s9_auth_admin(p_room, p_in);
  v_s      jsonb;
  v_ids    uuid[];        -- 참가자 (joined_at 순)
  v_n      integer;
  v_nums   integer[];
  v_order  uuid[];        -- 타깃 순환 순서 (= Results.chain)
  v_jorder uuid[];
  v_morder uuid[];
  v_roles  text[];
  v_deck   text[] := '{}';
  v_job    text;
  v_dlist  integer[];
  v_need   integer;
  v_have   integer;
  v_use    jsonb := '{}';
  v_cuse   jsonb := '{}';
  v_codes  text[];
  v_cats   text[];
  v_rm     s9_room_missions;
  v_word   text;
  v_end_at bigint;
  v_ends   timestamptz;
  v_span   numeric;
  v_k      integer;
  v_jobs   boolean;
  i        integer;
  k        integer;
  dd       integer;
begin
  if v_r.status <> 'READY' then
    raise exception '참가 마감 후 시작할 수 있습니다.' using errcode = 'P0001';
  end if;
  v_s := v_r.settings;
  v_ids := array(select id from s9_players where room_id = p_room order by joined_at, join_seq);
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n < 4 then
    raise exception '최소 4명이 필요합니다.' using errcode = 'P0001';
  end if;
  if exists (select 1 from s9_players where room_id = p_room and not is_ready) then
    raise exception '모든 요원이 준비 완료해야 합니다.' using errcode = 'P0001';
  end if;

  -- 5) 풀 검사 먼저: 난이도별 배정 가능 미션 수 >= 필요 수
  v_dlist := (array[1, 2, 3, 1, 2, 3])[1:s9_int(v_s -> 'mission_count', 1, 6, 3)::integer];
  for dd in 1..3 loop
    select count(*) into v_need from unnest(v_dlist) as u(x) where u.x = dd;
    select count(*) into v_have from s9_room_missions rm
     where rm.room_id = p_room and rm.active and rm.difficulty = dd
       and s9_pool_ok(rm.min_people, rm.tags, v_n, v_s -> 'ctx');
    if v_have < v_need then
      raise exception '「%」 미션이 부족합니다.', (array['쉬움', '보통', '어려움'])[dd] using errcode = 'P0001';
    end if;
  end loop;

  -- 1) 요원 코드: [1..n] 을 Fisher–Yates 로 섞어 joined_at 순 참가자에게
  update s9_players set agent_code = null where room_id = p_room;
  v_nums := s9_shuffle(array(select generate_series(1, v_n)));
  for i in 1..v_n loop
    update s9_players set agent_code = lpad(v_nums[i]::text, 3, '0') where id = v_ids[i];
  end loop;

  -- 2) 비밀 타깃: 섞은 순서의 순환 (자기 자신 불가, 1명이 정확히 1명을 노림)
  delete from s9_targets where room_id = p_room;
  v_order := s9_shuffle(v_ids);
  for i in 1..v_n loop
    insert into s9_targets (room_id, player_id, target_id, ord, created_at)
    values (p_room, v_order[i], v_order[(i % v_n) + 1], i, p_now);
  end loop;

  -- 3) 비밀 직업: roles 덱을 Fisher–Yates 로 섞고, n 이 덱보다 크면 (다시 섞은) 덱을 이어 붙인다
  v_jobs := s9_bool(v_s -> 'jobs_on', false);
  update s9_players set job_key = null, job_uses_left = 0 where room_id = p_room;
  v_roles := array(select key from s9_roles order by sort_order, key);
  if v_jobs and coalesce(array_length(v_roles, 1), 0) > 0 then
    while coalesce(array_length(v_deck, 1), 0) < v_n loop
      v_deck := v_deck || s9_shuffle(v_roles);
    end loop;
    v_jorder := s9_shuffle(v_ids);
    for i in 1..v_n loop
      v_job := v_deck[i];
      update s9_players set job_key = v_job, job_uses_left = (select uses from s9_roles where key = v_job)
       where id = v_jorder[i];
    end loop;
  end if;

  -- 4) 저격권·교체권, 게임별 상태 초기화
  update s9_players
     set snipes_left = s9_int(v_s -> 'snipes', 0, 10, 2), swaps_left = s9_int(v_s -> 'swaps', 0, 5, 1),
         prophecy_code = null, thief_target_id = null, shield_used = false, intro_seen = false
   where room_id = p_room;

  -- 5) 기본 미션: 섞은 참가자 순서로 D 의 난이도마다 1개
  --    점수 = global_use*100 + (이미 가진 category 40) + global_cat_use*3 + random*10 → 최솟값
  delete from s9_player_missions where room_id = p_room;
  v_morder := s9_shuffle(v_ids);
  for i in 1..v_n loop
    v_codes := '{}';
    v_cats := '{}';
    for k in 1..array_length(v_dlist, 1) loop
      select rm.* into v_rm
        from s9_room_missions rm
       where rm.room_id = p_room and rm.active and rm.difficulty = v_dlist[k]
         and s9_pool_ok(rm.min_people, rm.tags, v_n, v_s -> 'ctx')
         and not (rm.code = any (v_codes))
       order by coalesce((v_use ->> rm.code)::integer, 0) * 100
              + (case when rm.category = any (v_cats) then 40 else 0 end)
              + coalesce((v_cuse ->> rm.category)::integer, 0) * 3
              + random() * 10
       limit 1;
      v_word := null;
      if v_rm.word_type is not null then
        select w.word into v_word from s9_words w where w.word_type = v_rm.word_type order by random() limit 1;
      end if;
      insert into s9_player_missions (room_id, player_id, room_mission_id, slot, code, difficulty, points, content,
                                      needs_target, consent, category, keyword, word, status, assigned_at)
      values (p_room, v_morder[i], v_rm.id, k, v_rm.code, v_rm.difficulty, v_rm.points, v_rm.content,
              v_rm.needs_target, v_rm.consent, v_rm.category, v_rm.keyword, v_word, 'ASSIGNED', p_now);
      v_use  := jsonb_set(v_use,  array[v_rm.code],     to_jsonb(coalesce((v_use  ->> v_rm.code)::integer, 0) + 1));
      v_cuse := jsonb_set(v_cuse, array[v_rm.category], to_jsonb(coalesce((v_cuse ->> v_rm.category)::integer, 0) + 1));
      v_codes := v_codes || v_rm.code;
      v_cats  := v_cats || v_rm.category;
    end loop;
  end loop;

  -- 6) 시간: end_at 이 now+10분보다 뒤면 사용, 아니면 duration_min
  v_end_at := s9_int(v_s -> 'end_at', 0, 9e15, 0);
  if v_end_at > 0 and s9_ts(v_end_at) > p_now + interval '10 minutes' then
    v_ends := s9_ts(v_end_at);
  else
    v_ends := p_now + s9_int(v_s -> 'duration_min', 30, 2880, 180) * interval '1 minute';
  end if;

  -- 7) 돌발 미션 일정
  delete from s9_emergency_events where room_id = p_room;
  v_k := s9_int(v_s -> 'emergency_count', 0, 10, 3);
  if s9_bool(v_s -> 'emergency_on', false) and v_k > 0 then
    if s9_bool(v_s -> 'emergency_auto', false) then
      v_span := s9_ms(v_ends) - s9_ms(p_now);
      insert into s9_emergency_events (room_id, seq, status, scheduled_at)
      select p_room, row_number() over (order by x.t), 'SCHEDULED', s9_ts(x.t)
        from (select round(s9_ms(p_now) + v_span * (0.15 + 0.70 * (g + random()::numeric) / v_k))::bigint as t
                from generate_series(0, v_k - 1) g) x;
    else
      insert into s9_emergency_events (room_id, seq, status, scheduled_at)
      select p_room, g, 'SCHEDULED', null from generate_series(1, v_k) g;
    end if;
  end if;

  -- 8) ACTIVE
  delete from s9_snipes where room_id = p_room;
  delete from s9_skill_logs where room_id = p_room;
  delete from s9_score_events where room_id = p_room;
  update s9_rooms
     set status = 'ACTIVE', started_at = p_now, ends_at = v_ends, ended_at = null, finished_at = null,
         results = null,
         warned_30 = (v_ends - p_now <= interval '30 minutes'),
         warned_10 = (v_ends - p_now <= interval '10 minutes')
   where id = p_room;
  perform s9_notice(p_room, p_now, 'phase', '작전 개시');
  for i in 1..v_n loop
    perform s9_log(p_room, v_ids[i], p_now, 'system',
                   format('요원 코드 발급 — AGENT %s', (select agent_code from s9_players where id = v_ids[i])));
    perform s9_log(p_room, v_ids[i], p_now, 'system', '비밀 타깃 배정');
    perform s9_log(p_room, v_ids[i], p_now, 'mission', format('기본 미션 %s개 지급', array_length(v_dlist, 1)));
    select job_key into v_job from s9_players where id = v_ids[i];
    if v_job is not null then
      perform s9_log(p_room, v_ids[i], p_now, 'skill',
                     format('비밀 직업 배정 — %s', (select name from s9_roles where key = v_job)));
    end if;
  end loop;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_emergency: 다음 SCHEDULED 돌발 미션 즉시 발동 (triggered_by='admin')
create or replace function public.s9_op_admin_emergency(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_ev uuid;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  if not s9_bool(v_r.settings -> 'emergency_on', false) then
    raise exception '돌발 미션이 꺼져 있습니다.' using errcode = 'P0001';
  end if;
  if exists (select 1 from s9_emergency_events where room_id = p_room and status = 'ACTIVE') then
    raise exception '이미 돌발 미션이 진행 중입니다.' using errcode = 'P0001';
  end if;
  select id into v_ev from s9_emergency_events
   where room_id = p_room and status = 'SCHEDULED' order by seq limit 1;
  if v_ev is null then
    raise exception '남은 돌발 미션이 없습니다.' using errcode = 'P0001';
  end if;
  perform s9_fire_event(p_room, v_ev, 'admin', p_now);
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_end: ACTIVE → 게임 종료 처리 (REVIEW)
create or replace function public.s9_op_admin_end(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  perform s9_end_game(p_room, p_now);
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_extend: ends_at += minutes (-120..600, 0 제외). now+1분보다 이르면 거부. 경고 플래그 재설정
create or replace function public.s9_op_admin_extend(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_m  integer;
  v_ne timestamptz;
begin
  if v_r.status <> 'ACTIVE' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  v_m := s9_int(p_in -> 'minutes', -120, 600, 0);
  if v_m = 0 then
    raise exception '연장할 시간을 입력하세요.' using errcode = 'P0001';
  end if;
  v_ne := v_r.ends_at + v_m * interval '1 minute';
  if v_ne < p_now + interval '1 minute' then
    raise exception '종료 시각이 너무 이릅니다.' using errcode = 'P0001';
  end if;
  update s9_rooms
     set ends_at = v_ne,
         warned_30 = (v_ne - p_now <= interval '30 minutes'),
         warned_10 = (v_ne - p_now <= interval '10 minutes')
   where id = p_room;
  perform s9_notice(p_room, p_now, 'system',
                    format('작전 시간 %s%s분 조정', case when v_m > 0 then '+' else '' end, v_m));
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- 판정 가능 여부: REVIEW, 또는 ACTIVE 이고 열람 제한이 아닌 관리자
create or replace function public.s9_judge_allowed(v_r public.s9_rooms) returns void
language plpgsql set search_path = public, extensions as $$
begin
  if v_r.status = 'REVIEW' then return; end if;
  if v_r.status = 'ACTIVE' and not s9_bool(v_r.settings -> 'admin_plays', false) then return; end if;
  raise exception '지금은 판정할 수 없습니다.' using errcode = 'P0001';
end $$;

-- admin_judge_mission: SUBMITTED/APPROVED/REJECTED → APPROVED/REJECTED
create or replace function public.s9_op_admin_judge_mission(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_pm s9_player_missions;
begin
  perform s9_judge_allowed(v_r);
  select * into v_pm from s9_player_missions
   where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'pm_id')) for no key update;
  if v_pm.id is null then
    raise exception '미션을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_pm.status not in ('SUBMITTED', 'APPROVED', 'REJECTED') then
    raise exception '판정할 수 있는 보고가 아닙니다.' using errcode = 'P0001';
  end if;
  update s9_player_missions
     set status = case when s9_bool(p_in -> 'approve', false) then 'APPROVED' else 'REJECTED' end, judged_at = p_now
   where id = v_pm.id;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_judge_emergency: 돌발 참가 행 판정
create or replace function public.s9_op_admin_judge_emergency(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_ep s9_emergency_participants;
begin
  perform s9_judge_allowed(v_r);
  select * into v_ep from s9_emergency_participants
   where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'ep_id')) for no key update;
  if v_ep.id is null then
    raise exception '돌발 미션 보고를 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if v_ep.status not in ('SUBMITTED', 'APPROVED', 'REJECTED') then
    raise exception '판정할 수 있는 보고가 아닙니다.' using errcode = 'P0001';
  end if;
  update s9_emergency_participants
     set status = case when s9_bool(p_in -> 'approve', false) then 'APPROVED' else 'REJECTED' end, judged_at = p_now
   where id = v_ep.id;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_judge_snipe: REVIEW 에서만. 매칭 미션 = 대상의, 저격 시점에 유효한, 같은 저격자 중복 아님. null → MISS
create or replace function public.s9_op_admin_judge_snipe(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r  s9_rooms := s9_auth_admin(p_room, p_in);
  v_s  s9_snipes;
  v_pm s9_player_missions;
begin
  if v_r.status <> 'REVIEW' then
    raise exception '판정 단계에서만 저격을 판정할 수 있습니다.' using errcode = 'P0001';
  end if;
  select * into v_s from s9_snipes
   where room_id = p_room and id = s9_uuid(s9_str(p_in -> 'snipe_id')) for no key update;
  if v_s.id is null then
    raise exception '저격 기록을 찾을 수 없습니다.' using errcode = 'P0001';
  end if;
  if not s9_bool(p_in -> 'matched_pm_id', false) then
    update s9_snipes set judged = true, matched_pm_id = null, judged_at = p_now where id = v_s.id;
    perform s9_bump(p_room, p_now);
    return jsonb_build_object('ok', true);
  end if;
  select * into v_pm from s9_player_missions
   where id = s9_uuid(s9_str(p_in -> 'matched_pm_id')) and player_id = v_s.target_id;
  if v_pm.id is null then
    raise exception '저격 대상의 미션이 아닙니다.' using errcode = 'P0001';
  end if;
  if not (v_pm.assigned_at <= v_s.created_at and (v_pm.replaced_at is null or v_pm.replaced_at > v_s.created_at)) then
    raise exception '저격 시점에 유효한 미션이 아닙니다.' using errcode = 'P0001';
  end if;
  if exists (select 1 from s9_snipes x
              where x.id <> v_s.id and x.sniper_id = v_s.sniper_id and x.matched_pm_id = v_pm.id) then
    raise exception '같은 미션에 대한 중복 저격입니다.' using errcode = 'P0001';
  end if;
  update s9_snipes set judged = true, matched_pm_id = v_pm.id, judged_at = p_now where id = v_s.id;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_approve_all: 모든 SUBMITTED 기본/돌발 미션 → APPROVED
create or replace function public.s9_op_admin_approve_all(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
  v_a integer;
  v_b integer;
begin
  perform s9_judge_allowed(v_r);
  update s9_player_missions set status = 'APPROVED', judged_at = p_now where room_id = p_room and status = 'SUBMITTED';
  get diagnostics v_a = row_count;
  update s9_emergency_participants set status = 'APPROVED', judged_at = p_now where room_id = p_room and status = 'SUBMITTED';
  get diagnostics v_b = row_count;
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true, 'approved_missions', v_a, 'approved_emergencies', v_b);
end $$;

-- admin_finalize: 미판정 확인 → §10 점수 계산 → score_events/results 저장 → FINISHED
create or replace function public.s9_op_admin_finalize(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
  v_a integer;
  v_b integer;
  v_c integer;
  v_out jsonb;
begin
  if v_r.status <> 'REVIEW' then
    raise exception '지금은 할 수 없는 작전입니다.' using errcode = 'P0001';
  end if;
  select count(*) into v_a from s9_player_missions where room_id = p_room and status = 'SUBMITTED';
  select count(*) into v_b from s9_emergency_participants where room_id = p_room and status = 'SUBMITTED';
  select count(*) into v_c from s9_snipes where room_id = p_room and not judged;
  if v_a + v_b + v_c > 0 then
    raise exception '판정이 끝나지 않았습니다 (미션 % · 돌발 % · 저격 %)', v_a, v_b, v_c using errcode = 'P0001';
  end if;

  v_out := s9_compute_results(p_room, p_now);

  insert into s9_score_events (room_id, player_id, event_type, ref_id, points, description, created_at)
  select p_room, (e ->> 'player_id')::uuid, e ->> 'event_type', (e ->> 'ref_id')::uuid,
         (e ->> 'points')::integer, e ->> 'description', p_now
    from jsonb_array_elements(v_out -> 'score_events') e
  on conflict (room_id, player_id, event_type, ref_id) do nothing;

  -- 방패·유령 소모 반영 (계산 자체는 이 컬럼들을 읽지 않으므로 재계산해도 결과가 같다)
  update s9_players set job_uses_left = 0, shield_used = true
   where room_id = p_room and id in (select (jsonb_array_elements_text(v_out -> 'shield_consumed'))::uuid);
  update s9_player_missions set ghost_consumed = true
   where room_id = p_room and id in (select (jsonb_array_elements_text(v_out -> 'ghost_consumed'))::uuid);

  update s9_rooms set status = 'FINISHED', finished_at = p_now, results = v_out -> 'results' where id = p_room;
  perform s9_notice(p_room, p_now, 'phase', '최종 결과 공개');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_reset: 비밀번호 재인증 후 게임 데이터 삭제, 참가자 유지(준비·코드·직업·수치 초기화) → LOBBY
create or replace function public.s9_op_admin_reset(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
begin
  if v_r.admin_password_hash <> crypt(s9_str(p_in -> 'password'), v_r.admin_password_hash) then
    raise exception '관리자 인증에 실패했습니다.' using errcode = 'P0001';
  end if;
  delete from s9_score_events where room_id = p_room;
  delete from s9_snipes where room_id = p_room;
  delete from s9_skill_logs where room_id = p_room;
  delete from s9_emergency_participants where room_id = p_room;
  delete from s9_emergency_events where room_id = p_room;
  delete from s9_player_missions where room_id = p_room;
  delete from s9_targets where room_id = p_room;
  delete from s9_notices where room_id = p_room;
  delete from s9_player_logs where room_id = p_room;
  update s9_players
     set is_ready = false, intro_seen = false, agent_code = null, job_key = null, job_uses_left = 0,
         snipes_left = 0, swaps_left = 0, prophecy_code = null, thief_target_id = null, shield_used = false
   where room_id = p_room;
  update s9_rooms
     set status = 'LOBBY', started_at = null, ends_at = null, ended_at = null, finished_at = null,
         results = null, warned_30 = false, warned_10 = false
   where id = p_room;
  perform s9_notice(p_room, p_now, 'system', '작전 초기화');
  perform s9_bump(p_room, p_now);
  return jsonb_build_object('ok', true);
end $$;

-- admin_export: 전체 데이터 JSON (토큰·해시·사진 제외). 열람 제한 관리자는 불가
create or replace function public.s9_op_admin_export(p_room uuid, p_in jsonb, p_now timestamptz) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_r s9_rooms := s9_auth_admin(p_room, p_in);
begin
  if s9_restricted(v_r.settings, v_r.status) then
    raise exception '게임 종료 후 열람할 수 있습니다.' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true, 'data', jsonb_build_object(
    'exported_at', s9_ms(p_now),
    'code', v_r.room_code, 'name', v_r.room_name, 'status', v_r.status, 'settings', v_r.settings,
    'version', (select version from s9_signals where room_id = p_room),
    'created_at', s9_ms(v_r.created_at), 'started_at', s9_ms(v_r.started_at), 'ends_at', s9_ms(v_r.ends_at),
    'ended_at', s9_ms(v_r.ended_at), 'finished_at', s9_ms(v_r.finished_at),
    'warned', jsonb_build_object('w30', v_r.warned_30, 'w10', v_r.warned_10),
    'results', v_r.results,
    'chain', (select coalesce(jsonb_agg(t.player_id order by t.ord), '[]'::jsonb) from s9_targets t where t.room_id = p_room),
    'targets', (select coalesce(jsonb_object_agg(t.player_id::text, t.target_id), '{}'::jsonb) from s9_targets t where t.room_id = p_room),
    'pool', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', rm.id, 'code', rm.code, 'difficulty', rm.difficulty, 'points', rm.points, 'content', rm.content,
               'needs_target', rm.needs_target, 'min_people', rm.min_people, 'category', rm.category,
               'keyword', rm.keyword, 'tags', to_jsonb(rm.tags), 'consent', rm.consent,
               'word_type', rm.word_type, 'active', rm.active) order by rm.sort_order, rm.code), '[]'::jsonb)
               from s9_room_missions rm where rm.room_id = p_room),
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id, 'nickname', x.nickname, 'avatar', x.avatar, 'agent_code', x.agent_code,
               'is_admin', x.is_admin, 'ready', x.is_ready, 'intro_seen', x.intro_seen,
               'failed', x.failed_attempts, 'locked_until', s9_ms(x.locked_until),
               'job_key', x.job_key, 'job_uses_left', x.job_uses_left, 'snipes_left', x.snipes_left,
               'swaps_left', x.swaps_left, 'prophecy_code', x.prophecy_code, 'thief_target_id', x.thief_target_id,
               'shield_used', x.shield_used, 'joined_at', s9_ms(x.joined_at), 'last_seen', s9_ms(x.last_seen),
               'log', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(l.at), 'kind', l.kind, 'text', l.text)
                                                 order by l.id), '[]'::jsonb)
                         from s9_player_logs l where l.player_id = x.id))
               order by x.joined_at, x.join_seq), '[]'::jsonb)
               from s9_players x where x.room_id = p_room),
    'pms', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', m.id, 'player_id', m.player_id, 'room_mission_id', m.room_mission_id, 'code', m.code,
               'slot', m.slot, 'difficulty', m.difficulty, 'points', m.points, 'content', m.content,
               'needs_target', m.needs_target, 'consent', m.consent, 'keyword', m.keyword, 'category', m.category,
               'word', m.word, 'status', m.status, 'assigned_at', s9_ms(m.assigned_at), 'opened_at', s9_ms(m.opened_at),
               'report', case when m.submitted_at is null then null else jsonb_build_object(
                           'content', m.report_content, 'performed_at', s9_ms(m.performed_at),
                           'related', to_jsonb(m.related_ids), 'witness', m.witness_id,
                           'has_photo', m.photo_data is not null, 'submitted_at', s9_ms(m.submitted_at)) end,
               'submitted_at', s9_ms(m.submitted_at), 'judged_at', s9_ms(m.judged_at),
               'replaced_at', s9_ms(m.replaced_at), 'is_double', m.is_double, 'ghost_at', s9_ms(m.ghost_at),
               'ghost_consumed', m.ghost_consumed, 'nullified_by', m.nullified_by)
               order by m.seq), '[]'::jsonb)
               from s9_player_missions m where m.room_id = p_room),
    'snipes', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', s.id, 'sniper_id', s.sniper_id, 'target_id', s.target_id, 'suspicious', s.suspicious,
               'guess', s.guess, 'evidence', s.evidence, 'request_id', s.request_id,
               'created_at', s9_ms(s.created_at), 'judged', s.judged, 'matched_pm_id', s.matched_pm_id)
               order by s.created_at, s.id), '[]'::jsonb)
               from s9_snipes s where s.room_id = p_room),
    'skills', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', l.id, 'player_id', l.player_id, 'skill_key', l.skill, 'target_player_id', l.target_player,
               'target_pm_id', l.target_pm, 'result_text', l.result_text, 'request_id', l.request_id,
               'created_at', s9_ms(l.created_at)) order by l.created_at, l.seq), '[]'::jsonb)
               from s9_skill_logs l where l.room_id = p_room),
    'events', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'seq', e.seq, 'status', e.status, 'scheduled_at', s9_ms(e.scheduled_at),
               'started_at', s9_ms(e.started_at), 'ends_at', s9_ms(e.ends_at), 'triggered_by', e.triggered_by)
               order by e.seq), '[]'::jsonb)
               from s9_emergency_events e where e.room_id = p_room),
    'eps', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', ep.id, 'event_id', ep.event_id, 'player_id', ep.player_id, 'code', ep.code,
               'content', ep.content, 'reward', ep.reward, 'needs_target', ep.needs_target,
               'started_at', s9_ms(ep.started_at), 'ends_at', s9_ms(ep.ends_at), 'status', ep.status,
               'report', case when ep.submitted_at is null then null else jsonb_build_object(
                           'content', ep.report_content, 'submitted_at', s9_ms(ep.submitted_at)) end)
               order by ep.seq), '[]'::jsonb)
               from s9_emergency_participants ep where ep.room_id = p_room),
    'notices', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(n.at), 'kind', n.kind, 'text', n.text)
                                          order by n.id), '[]'::jsonb)
               from s9_notices n where n.room_id = p_room),
    'score_events', (select coalesce(jsonb_agg(jsonb_build_object(
               'player_id', se.player_id, 'event_type', se.event_type, 'ref_id', se.ref_id, 'points', se.points,
               'description', se.description, 'created_at', s9_ms(se.created_at)) order by se.id), '[]'::jsonb)
               from s9_score_events se where se.room_id = p_room)));
end $$;


-- =============================================================================
-- 7. Scoring (§10) — deterministic, no random
-- =============================================================================

-- 기본 미션 최종 상태. 우선순위: REPLACED → EXPOSED → NULLIFIED → SUCCESS(APPROVED) → REJECTED → EXPIRED
-- p_exposed: {pm_id: sniper_id} (HIT 로 노출된 미션)
create or replace function public.s9_final_missions(p_room uuid, p_exposed jsonb)
returns table (pm_id uuid, player_id uuid, slot integer, assigned_at timestamptz, pm_seq bigint, code text,
               difficulty integer, content text, word text, final text, pts integer, dbl integer,
               is_double boolean, exposed_by uuid, report jsonb, nullified_by uuid)
language sql stable set search_path = public, extensions as $$
  select m.id, m.player_id, m.slot, m.assigned_at, m.seq, m.code, m.difficulty, m.content, m.word, f.final,
         case when f.final = 'SUCCESS' then m.points else 0 end,
         case when f.final = 'SUCCESS' and m.is_double then m.points else 0 end,
         m.is_double,
         (p_exposed ->> m.id::text)::uuid,
         case when m.submitted_at is null then null
              else jsonb_build_object('content', m.report_content, 'performed_at', s9_ms(m.performed_at)) end,
         m.nullified_by
    from s9_player_missions m
   cross join lateral (
     select case when m.status = 'REPLACED'        then 'REPLACED'
                 when p_exposed ? m.id::text        then 'EXPOSED'
                 when m.nullified_by is not null    then 'NULLIFIED'
                 when m.status = 'APPROVED'         then 'SUCCESS'
                 when m.status = 'REJECTED'         then 'REJECTED'
                 else 'EXPIRED' end as final) f
   where m.room_id = p_room
$$;

-- 점수 산정 (§10). 순수 계산: 아무것도 쓰지 않고, random 을 쓰지 않는다.
-- 반환: { results: Results(§6.4), score_events: [...], shield_consumed: [player_id], ghost_consumed: [pm_id] }
-- 같은 데이터·같은 p_now 면 몇 번을 호출해도 같은 JSON 이 나온다.
create or replace function public.s9_compute_results(p_room uuid, p_now timestamptz) returns jsonb
language plpgsql stable set search_path = public, extensions as $$
declare
  s         record;
  t         record;
  v_exposed jsonb := '{}';   -- pm_id → sniper_id
  v_ghost   jsonb := '{}';   -- pm_id → snipe_id   (유령 소모)
  v_shield  jsonb := '{}';   -- player_id → snipe_id (방패 소모)
  v_sres    jsonb := '{}';   -- snipe_id → {result, points, ord}
  v_res     text;
  v_pts     integer;
  v_ord     integer := 0;
  v_base    jsonb;           -- player_id → 1~8단계 집계
  v_thief   jsonb := '{}';   -- player_id → 도둑 점수 합
  v_steals  jsonb := '[]';
  v_steal   integer;
  v_ranking jsonb;
  v_awards  jsonb := '[]';
  v_a       jsonb;
  v_any_snipe boolean;
begin
  -- 3·4) 저격 판정 + 방패·유령 (created_at ASC, id ASC)
  for s in
    select sn.id, sn.sniper_id, sn.target_id, sn.created_at, pm.id as pm_id, pm.ghost_at, tp.job_key as target_job
      from s9_snipes sn
      join s9_players tp on tp.id = sn.target_id
      left join s9_player_missions pm on pm.id = sn.matched_pm_id
     where sn.room_id = p_room
     order by sn.created_at, sn.id
  loop
    v_ord := v_ord + 1;
    v_pts := 0;
    if s.pm_id is null then
      v_res := 'MISS'; v_pts := -100;
    elsif v_exposed ? s.pm_id::text then
      v_res := 'DUPLICATE';
    elsif s.ghost_at is not null and s.ghost_at <= s.created_at and not (v_ghost ? s.pm_id::text) then
      v_res := 'BLOCKED_GHOST';
      v_ghost := v_ghost || jsonb_build_object(s.pm_id::text, s.id);
    elsif s.target_job = 'SHIELD' and not (v_shield ? s.target_id::text) then
      v_res := 'BLOCKED_SHIELD';
      v_shield := v_shield || jsonb_build_object(s.target_id::text, s.id);
    else
      v_res := 'HIT'; v_pts := 200;
      v_exposed := v_exposed || jsonb_build_object(s.pm_id::text, s.sniper_id);
    end if;
    v_sres := v_sres || jsonb_build_object(s.id::text, jsonb_build_object('result', v_res, 'points', v_pts, 'ord', v_ord));
  end loop;

  -- 1·2·5~8) 참가자별 집계
  select coalesce(jsonb_object_agg(x.id::text, jsonb_build_object(
           'mission', coalesce(fm.mission, 0), 'double', coalesce(fm.dbl, 0),
           'success_count', coalesce(fm.sc, 0), 'hard_success', coalesce(fm.hs, 0),
           'emergency', coalesce(em.pts, 0), 'emergency_success', coalesce(em.cnt, 0),
           'snipe', coalesce(sp.pts, 0), 'snipe_hits', coalesce(sp.hits, 0), 'snipe_misses', coalesce(sp.misses, 0),
           'times_sniped', coalesce(ts.cnt, 0))), '{}'::jsonb)
    into v_base
    from s9_players x
    left join (select f.player_id, sum(f.pts) as mission, sum(f.dbl) as dbl,
                      count(*) filter (where f.final = 'SUCCESS') as sc,
                      count(*) filter (where f.final = 'SUCCESS' and f.difficulty = 3) as hs
                 from s9_final_missions(p_room, v_exposed) f group by f.player_id) fm on fm.player_id = x.id
    left join (select ep.player_id, sum(ep.reward) as pts, count(*) as cnt
                 from s9_emergency_participants ep
                where ep.room_id = p_room and ep.status = 'APPROVED' group by ep.player_id) em on em.player_id = x.id
    left join (select sn.sniper_id, sum((v_sres -> sn.id::text ->> 'points')::integer) as pts,
                      count(*) filter (where v_sres -> sn.id::text ->> 'result' = 'HIT') as hits,
                      count(*) filter (where v_sres -> sn.id::text ->> 'result' = 'MISS') as misses
                 from s9_snipes sn where sn.room_id = p_room group by sn.sniper_id) sp on sp.sniper_id = x.id
    left join (select sn.target_id, count(*) as cnt
                 from s9_snipes sn where sn.room_id = p_room group by sn.target_id) ts on ts.target_id = x.id
   where x.room_id = p_room;

  -- 9) 도둑: 사용 시각 순. steal = min(100, max(0, 대상 mission+double)) — 6~7단계 값 기준
  for t in
    select l.id, l.player_id, l.target_player
      from s9_skill_logs l
     where l.room_id = p_room and l.skill = 'THIEF' and l.target_player is not null
     order by l.created_at, l.id
  loop
    v_steal := least(100, greatest(0, coalesce((v_base -> t.target_player::text ->> 'mission')::integer, 0)
                                    + coalesce((v_base -> t.target_player::text ->> 'double')::integer, 0)));
    v_thief := jsonb_set(v_thief, array[t.player_id::text],
                         to_jsonb(coalesce((v_thief ->> t.player_id::text)::integer, 0) + v_steal));
    v_thief := jsonb_set(v_thief, array[t.target_player::text],
                         to_jsonb(coalesce((v_thief ->> t.target_player::text)::integer, 0) - v_steal));
    v_steals := v_steals || jsonb_build_array(jsonb_build_object(
                  'skill_id', t.id, 'thief', t.player_id, 'target', t.target_player,
                  'steal', v_steal, 'ord', jsonb_array_length(v_steals) + 1));
  end loop;

  -- 10) 합계·순위: total DESC → success_count DESC → snipe_hits DESC → hard_success DESC, 동점은 같은 순위(1,1,3)
  with b as (
    select x.id, x.nickname, x.avatar, x.agent_code, x.job_key, x.joined_at, x.join_seq, tg.target_id,
           (v_base -> x.id::text ->> 'mission')::integer           as mission,
           (v_base -> x.id::text ->> 'double')::integer            as dbl,
           (v_base -> x.id::text ->> 'emergency')::integer         as emergency,
           (v_base -> x.id::text ->> 'snipe')::integer             as snipe,
           coalesce((v_thief ->> x.id::text)::integer, 0)          as thief,
           (v_base -> x.id::text ->> 'success_count')::integer     as sc,
           (v_base -> x.id::text ->> 'hard_success')::integer      as hs,
           (v_base -> x.id::text ->> 'snipe_hits')::integer        as hits,
           (v_base -> x.id::text ->> 'snipe_misses')::integer      as misses,
           (v_base -> x.id::text ->> 'times_sniped')::integer      as sniped,
           (v_base -> x.id::text ->> 'emergency_success')::integer as es
      from s9_players x left join s9_targets tg on tg.player_id = x.id
     where x.room_id = p_room
  ), r as (
    select b.*, b.mission + b.dbl + b.emergency + b.snipe + b.thief as total,
           rank() over (order by b.mission + b.dbl + b.emergency + b.snipe + b.thief desc,
                                 b.sc desc, b.hits desc, b.hs desc) as rnk
      from b
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'player_id', r.id, 'nickname', r.nickname, 'avatar', r.avatar, 'agent_code', r.agent_code,
           'rank', r.rnk, 'total', r.total,
           'breakdown', jsonb_build_object('mission', r.mission, 'double', r.dbl, 'emergency', r.emergency,
                                           'snipe', r.snipe, 'thief', r.thief),
           'success_count', r.sc, 'hard_success', r.hs, 'snipe_hits', r.hits, 'snipe_misses', r.misses,
           'times_sniped', r.sniped, 'emergency_success', r.es, 'skill_net', r.dbl + r.thief,
           'job', (select jsonb_build_object('key', ro.key, 'name', ro.name, 'en', ro.en)
                     from s9_roles ro where ro.key = r.job_key),
           'target_id', r.target_id)
         order by r.rnk, coalesce(r.agent_code, ''), r.joined_at, r.join_seq), '[]'::jsonb)
    into v_ranking
    from r;

  -- 특별상 (동점 공동 수상, 조건 미충족 시 생략). player_ids 는 ranking 순서
  v_any_snipe := exists (select 1 from s9_snipes where room_id = p_room);
  if jsonb_array_length(v_ranking) > 0 then
    v_awards := v_awards || jsonb_build_array(jsonb_build_object(
      'key', 'LEGEND', 'title', '전설의 요원', 'desc', format('최종 %s점', v_ranking -> 0 ->> 'total'),
      'player_ids', (select jsonb_agg(e -> 'player_id' order by o) from jsonb_array_elements(v_ranking) with ordinality as a(e, o)
                      where (e ->> 'rank')::integer = 1)));
    v_a := s9_award(v_ranking, 'SHARPSHOOTER', '명사수상', 'snipe_hits', false, 1, '저격 성공 %s회');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    v_a := s9_award(v_ranking, 'WRONG_TREE', '헛다리상', 'snipe_misses', false, 1, '저격 실패 %s회');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    if v_any_snipe then
      v_a := s9_award(v_ranking, 'INVISIBLE', '투명인간상', 'times_sniped', true, null, '저격당한 횟수 %s회');
      if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    end if;
    v_a := s9_award(v_ranking, 'PUBLIC_ENEMY', '공공의 적', 'times_sniped', false, 1, '저격당한 횟수 %s회');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    v_a := s9_award(v_ranking, 'FIRST_RESPONDER', '긴급 출동상', 'emergency_success', false, 1, '돌발 미션 성공 %s회');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    v_a := s9_award(v_ranking, 'PERFECTIONIST', '미션 집착상', 'success_count', false, 1, '기본 미션 성공 %s개');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
    v_a := s9_award(v_ranking, 'PLOT_TWIST', '반전의 주인공', 'skill_net', false, 1, '특수 능력으로 +%s점');
    if v_a is not null then v_awards := v_awards || jsonb_build_array(v_a); end if;
  end if;

  return jsonb_build_object(
    'results', jsonb_build_object(
      'computed_at', s9_ms(p_now),
      'ranking', v_ranking,
      -- missions: 요원 코드 ASC → slot ASC → assigned_at ASC
      'missions', (select coalesce(jsonb_agg(jsonb_build_object(
                     'player_id', f.player_id, 'slot', f.slot, 'code', f.code, 'difficulty', f.difficulty,
                     'content', f.content, 'word', f.word, 'final', f.final, 'points', f.pts,
                     'double', f.is_double, 'exposed_by', f.exposed_by, 'report', f.report)
                     order by coalesce(x.agent_code, ''), x.joined_at, x.join_seq, f.slot, f.assigned_at, f.pm_seq), '[]'::jsonb)
                     from s9_final_missions(p_room, v_exposed) f join s9_players x on x.id = f.player_id),
      'chain', (select coalesce(jsonb_agg(tg.player_id order by tg.ord), '[]'::jsonb)
                  from s9_targets tg where tg.room_id = p_room),
      'snipes', (select coalesce(jsonb_agg(jsonb_build_object(
                   'id', sn.id, 'sniper_id', sn.sniper_id, 'target_id', sn.target_id, 'suspicious', sn.suspicious,
                   'guess', sn.guess, 'evidence', sn.evidence, 'created_at', s9_ms(sn.created_at),
                   'actual', pm.content, 'result', v_sres -> sn.id::text ->> 'result',
                   'points', (v_sres -> sn.id::text ->> 'points')::integer)
                   order by sn.created_at, sn.id), '[]'::jsonb)
                   from s9_snipes sn left join s9_player_missions pm on pm.id = sn.matched_pm_id
                  where sn.room_id = p_room),
      -- jobs: ranking 순서. uses = 능력 사용 + 자동 효과 (유령/방패 발동, 암살 성공, 도둑 강탈), at ASC (안정 정렬)
      'jobs', (with uses as (
                 select l.player_id as pid, l.created_at as at, 0 as grp, l.seq::numeric as sub, l.result_text as text
                   from s9_skill_logs l where l.room_id = p_room
                 union all
                 select sn.target_id, sn.created_at, 1, (v_sres -> sn.id::text ->> 'ord')::numeric,
                        case when v_sres -> sn.id::text ->> 'result' = 'BLOCKED_GHOST'
                             then format('유령 위장 발동 — %s의 저격 무효', s9_agent(sn.sniper_id))
                             else format('방패 발동 — %s의 저격 방어', s9_agent(sn.sniper_id)) end
                   from s9_snipes sn
                  where sn.room_id = p_room
                    and v_sres -> sn.id::text ->> 'result' in ('BLOCKED_GHOST', 'BLOCKED_SHIELD')
                 union all
                 select f.nullified_by, p_now, 2,
                        row_number() over (order by coalesce(ow.agent_code, ''), ow.joined_at, ow.join_seq,
                                                    f.slot, f.assigned_at, f.pm_seq)::numeric,
                        format('암살 성공 — %s의 미션 「%s」 무효화', s9_agent(f.player_id), f.content)
                   from s9_final_missions(p_room, v_exposed) f join s9_players ow on ow.id = f.player_id
                  where f.final = 'NULLIFIED' and f.nullified_by is not null
                 union all
                 select (st ->> 'thief')::uuid, p_now, 3, (st ->> 'ord')::numeric,
                        format('%s에게서 %s점 강탈', s9_agent((st ->> 'target')::uuid), st ->> 'steal')
                   from jsonb_array_elements(v_steals) st
               )
               select coalesce(jsonb_agg(jsonb_build_object(
                        'player_id', rk -> 'player_id', 'job', rk -> 'job',
                        'uses', (select coalesce(jsonb_agg(jsonb_build_object('at', s9_ms(u.at), 'text', u.text)
                                                           order by u.at, u.grp, u.sub), '[]'::jsonb)
                                   from uses u where u.pid = (rk ->> 'player_id')::uuid))
                        order by o), '[]'::jsonb)
                 from jsonb_array_elements(v_ranking) with ordinality as a(rk, o)),
      -- emergencies: 발동 시각 순, 같은 이벤트 안에서는 배정 순서
      'emergencies', (select coalesce(jsonb_agg(jsonb_build_object(
                        'player_id', ep.player_id, 'seq', e.seq, 'content', ep.content, 'status', ep.status,
                        'reward', ep.reward) order by ep.started_at, ep.seq), '[]'::jsonb)
                        from s9_emergency_participants ep join s9_emergency_events e on e.id = ep.event_id
                       where ep.room_id = p_room),
      'awards', v_awards),
    'score_events', (select coalesce(jsonb_agg(z.ev order by z.grp, z.o1, z.o2), '[]'::jsonb) from (
        select 0 as grp, ep.started_at::text as o1, ep.seq::numeric as o2,
               jsonb_build_object('player_id', ep.player_id, 'event_type', 'EMERGENCY', 'ref_id', ep.id,
                                  'points', ep.reward, 'description', '돌발 미션 성공') as ev
          from s9_emergency_participants ep where ep.room_id = p_room and ep.status = 'APPROVED'
        union all
        select 1, f.player_id::text, f.pm_seq,
               jsonb_build_object('player_id', f.player_id, 'event_type', 'MISSION', 'ref_id', f.pm_id,
                                  'points', f.pts, 'description', format('미션 #%s 성공', f.slot))
          from s9_final_missions(p_room, v_exposed) f where f.final = 'SUCCESS'
        union all
        select 1, f.player_id::text, f.pm_seq + 0.5,
               jsonb_build_object('player_id', f.player_id, 'event_type', 'DOUBLE', 'ref_id', f.pm_id,
                                  'points', f.dbl, 'description', '더블 요원 2배')
          from s9_final_missions(p_room, v_exposed) f where f.final = 'SUCCESS' and f.is_double
        union all
        select 2, '', (v_sres -> sn.id::text ->> 'ord')::numeric,
               jsonb_build_object('player_id', sn.sniper_id,
                                  'event_type', case when v_sres -> sn.id::text ->> 'result' = 'HIT' then 'SNIPE_HIT' else 'SNIPE_MISS' end,
                                  'ref_id', sn.id, 'points', (v_sres -> sn.id::text ->> 'points')::integer,
                                  'description', case when v_sres -> sn.id::text ->> 'result' = 'HIT' then '저격 성공' else '저격 실패' end)
          from s9_snipes sn where sn.room_id = p_room and v_sres -> sn.id::text ->> 'result' in ('HIT', 'MISS')
        union all
        select 3, '', (st ->> 'ord')::numeric,
               jsonb_build_object('player_id', st -> 'thief', 'event_type', 'THIEF_GAIN', 'ref_id', st -> 'skill_id',
                                  'points', (st ->> 'steal')::integer, 'description', '도둑 강탈')
          from jsonb_array_elements(v_steals) st where (st ->> 'steal')::integer > 0
        union all
        select 3, '', (st ->> 'ord')::numeric + 0.5,
               jsonb_build_object('player_id', st -> 'target', 'event_type', 'THIEF_LOSS', 'ref_id', st -> 'skill_id',
                                  'points', -(st ->> 'steal')::integer, 'description', '도둑 피해')
          from jsonb_array_elements(v_steals) st where (st ->> 'steal')::integer > 0
      ) z),
    'shield_consumed', (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(v_shield) k),
    'ghost_consumed',  (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(v_ghost) k));
end $$;

-- 특별상 1개: metric 의 최댓값(p_min=true 면 최솟값)을 가진 참가자들. p_floor 미만이면 null
create or replace function public.s9_award(p_ranking jsonb, p_key text, p_title text, p_metric text,
                                           p_min boolean, p_floor integer, p_desc text) returns jsonb
language sql immutable as $$
  with x as (
    select a.e ->> 'player_id' as pid, (a.e ->> p_metric)::integer as v, a.o
      from jsonb_array_elements(p_ranking) with ordinality as a(e, o)
  ), b as (
    select case when p_min then min(v) else max(v) end as best from x
  )
  select case when b.best is null or (p_floor is not null and b.best < p_floor) then null
              else jsonb_build_object('key', p_key, 'title', p_title, 'desc', format(p_desc, b.best),
                                      'player_ids', (select jsonb_agg(x.pid order by x.o) from x where x.v = b.best)) end
    from b
$$;


-- =============================================================================
-- 8. Public entry point
-- =============================================================================

-- s9_call(p): 단일 진입점. now 결정 → (create_room 제외) 방 찾기 → tick → op 실행
create or replace function public.s9_call(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_now  timestamptz := date_trunc('milliseconds', clock_timestamp());
  v_in   jsonb := case when jsonb_typeof(p) = 'object' then p else '{}'::jsonb end;
  v_op   text;
  v_room uuid;
  v_dbg  numeric;
begin
  -- testing hook: only when the DB/role setting s9.allow_debug_now = 'on'
  if v_in ? 'debug_now' and coalesce(current_setting('s9.allow_debug_now', true), '') = 'on' then
    v_dbg := s9_num(v_in -> 'debug_now');
    if v_dbg is not null and v_dbg > 0 and v_dbg < 9e15 then
      v_now := s9_ts(floor(v_dbg)::bigint);
    end if;
  end if;

  v_op := s9_str(v_in -> 'op');
  if v_op = 'create_room' then
    return s9_op_create_room(v_in, v_now);
  end if;

  v_room := s9_find_room(v_in -> 'room');
  perform s9_tick(v_room, v_now);

  case v_op
    when 'state'       then return s9_op_state(v_room, v_in, v_now);
    when 'admin_login' then return s9_op_admin_login(v_room, v_in, v_now);
    when 'join'        then return s9_op_join(v_room, v_in, v_now);
    when 'recover'     then return s9_op_recover(v_room, v_in, v_now);
    when 'photo'       then return s9_op_photo(v_room, v_in, v_now);
    else null;
  end case;

  if left(v_op, 6) = 'admin_' then
    case v_op
      when 'admin_lock'            then return s9_op_admin_lock(v_room, v_in, v_now);
      when 'admin_unlock'          then return s9_op_admin_unlock(v_room, v_in, v_now);
      when 'admin_kick'            then return s9_op_admin_kick(v_room, v_in, v_now);
      when 'admin_settings'        then return s9_op_admin_settings(v_room, v_in, v_now);
      when 'admin_mission_upsert'  then return s9_op_admin_mission_upsert(v_room, v_in, v_now);
      when 'admin_mission_delete'  then return s9_op_admin_mission_delete(v_room, v_in, v_now);
      when 'admin_start'           then return s9_op_admin_start(v_room, v_in, v_now);
      when 'admin_emergency'       then return s9_op_admin_emergency(v_room, v_in, v_now);
      when 'admin_end'             then return s9_op_admin_end(v_room, v_in, v_now);
      when 'admin_extend'          then return s9_op_admin_extend(v_room, v_in, v_now);
      when 'admin_judge_mission'   then return s9_op_admin_judge_mission(v_room, v_in, v_now);
      when 'admin_judge_emergency' then return s9_op_admin_judge_emergency(v_room, v_in, v_now);
      when 'admin_judge_snipe'     then return s9_op_admin_judge_snipe(v_room, v_in, v_now);
      when 'admin_approve_all'     then return s9_op_admin_approve_all(v_room, v_in, v_now);
      when 'admin_finalize'        then return s9_op_admin_finalize(v_room, v_in, v_now);
      when 'admin_reset'           then return s9_op_admin_reset(v_room, v_in, v_now);
      when 'admin_export'          then return s9_op_admin_export(v_room, v_in, v_now);
      else
        perform s9_auth_admin(v_room, v_in);
        raise exception '알 수 없는 요청입니다.' using errcode = 'P0001';
    end case;
  end if;

  case v_op
    when 'set_ready'        then return s9_op_set_ready(v_room, v_in, v_now);
    when 'seen_intro'       then return s9_op_seen_intro(v_room, v_in, v_now);
    when 'open_mission'     then return s9_op_open_mission(v_room, v_in, v_now);
    when 'report_mission'   then return s9_op_report_mission(v_room, v_in, v_now);
    when 'replace_mission'  then return s9_op_replace_mission(v_room, v_in, v_now);
    when 'snipe'            then return s9_op_snipe(v_room, v_in, v_now);
    when 'use_skill'        then return s9_op_use_skill(v_room, v_in, v_now);
    when 'report_emergency' then return s9_op_report_emergency(v_room, v_in, v_now);
    else
      perform s9_auth_player(v_room, v_in);
      raise exception '알 수 없는 요청입니다.' using errcode = 'P0001';
  end case;
end $$;


-- =============================================================================
-- 9. Privileges (same block as policies.sql; repeated so load order is irrelevant)
-- =============================================================================
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 's9\_%'
  loop
    execute format('revoke all on function %s from public', f.sig);
    execute format('revoke all on function %s from anon, authenticated', f.sig);
  end loop;
  execute 'grant execute on function public.s9_call(jsonb) to anon, authenticated';
end $$;

-- 헬퍼 함수에도 search_path 고정 (Supabase 보안 점검 function_search_path_mutable 대응)
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 's9\_%'
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')
  loop
    execute format('alter function %s set search_path = public, extensions', f.sig);
  end loop;
end $$;
