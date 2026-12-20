/* ============================================================================
 * SECRET 9 — 오프라인 게임 엔진 (js/engine.js)
 *
 * docs/API.md 계약을 그대로 구현한 "로컬 서버". 실시간 모드에서는
 * supabase/functions.sql 의 s9_call() 이 같은 역할을 한다.
 *
 *   S9Engine.call(db, p)  →  { ok:true, ... }   (실패 시 S9Error throw)
 *
 * db 는 { rooms:{ CODE: Room }, debug:false } 형태의 순수 JSON 객체이며
 * 호출자가 LocalStorage 에 저장한다 (js/realtime.js 의 LocalBackend).
 * 원본 데이터(미션·직업·돌발 미션·단어)는 window.S9_DATA 에서 읽는다.
 * ========================================================================== */
(function (G) {
  'use strict';

  /** 사용자에게 그대로 보여 줄 한국어 오류 */
  class S9Error extends Error {}
  const fail = (m) => { throw new S9Error(m); };

  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const DIFF_NAME = { 1: '쉬움', 2: '보통', 3: '어려움' };
  const MIN = 60000;
  const SNIPE_HIT = 200, SNIPE_MISS = -100, THIEF_MAX = 100;
  const DEFAULTS = {
    max_players: 9, duration_min: 180, end_at: null, mission_count: 3, snipes: 2, swaps: 1,
    emergency_on: true, emergency_count: 3, emergency_auto: true, jobs_on: true, admin_plays: true,
    ctx: { food: true, song: true, photo: true, touch: true },
  };

  /* ---------------- 공통 유틸 ---------------- */
  const data = () => G.S9_DATA || fail('게임 데이터가 없습니다.');
  const rnd = () => {
    if (G.crypto && G.crypto.getRandomValues) { const a = new Uint32Array(1); G.crypto.getRandomValues(a); return a[0] / 4294967296; }
    return Math.random();
  };
  /** Fisher–Yates 셔플 (제자리) */
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const uuid = () => (G.crypto && G.crypto.randomUUID) ? G.crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = rnd() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  const rtoken = () => { let s = ''; for (let i = 0; i < 40; i++) s += Math.floor(rnd() * 16).toString(16); return s; };
  /** 동기 해시 (cyrb53 두 번) — 오프라인 전용. 실시간 모드는 서버에서 sha256/bcrypt 사용 */
  function hash(str) {
    const one = (s, seed) => {
      let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
      for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
    };
    return one(String(str), 9) + one(String(str), 99);
  }
  const int = (v, lo, hi, d) => { const n = Number(v); const x = Number.isFinite(n) ? Math.round(n) : d; return Math.max(lo, Math.min(hi, x)); };
  const bool = (v, d) => (v === undefined || v === null) ? !!d : !!v;
  const str = (v) => (v === undefined || v === null) ? '' : String(v);
  /** 길이 검사 + trim */
  function text(v, lo, hi, label) {
    const s = str(v).replace(/\r\n/g, '\n').trim();
    if (s.length < lo || s.length > hi) fail(lo > 0 ? `${label}을(를) ${lo}~${hi}자로 입력하세요.` : `${label}은(는) ${hi}자 이내로 입력하세요.`);
    return s;
  }

  /* ---------------- 설정 ---------------- */
  function normSettings(x, base) {
    const b = Object.assign({}, DEFAULTS, base || {}); x = x || {};
    const bc = Object.assign({}, DEFAULTS.ctx, b.ctx || {}); const xc = x.ctx || {};
    return {
      max_players: int(x.max_players ?? b.max_players, 4, 20, 9),
      duration_min: int(x.duration_min ?? b.duration_min, 30, 2880, 180),
      end_at: x.end_at === undefined ? (b.end_at || null) : (x.end_at ? int(x.end_at, 0, 9e15, 0) || null : null),
      mission_count: int(x.mission_count ?? b.mission_count, 1, 6, 3),
      snipes: int(x.snipes ?? b.snipes, 0, 10, 2),
      swaps: int(x.swaps ?? b.swaps, 0, 5, 1),
      emergency_on: bool(x.emergency_on, b.emergency_on),
      emergency_count: int(x.emergency_count ?? b.emergency_count, 0, 10, 3),
      emergency_auto: bool(x.emergency_auto, b.emergency_auto),
      jobs_on: bool(x.jobs_on, b.jobs_on),
      admin_plays: bool(x.admin_plays, b.admin_plays),
      ctx: { food: bool(xc.food, bc.food), song: bool(xc.song, bc.song), photo: bool(xc.photo, bc.photo), touch: bool(xc.touch, bc.touch) },
    };
  }

  /* ---------------- 조회 헬퍼 ---------------- */
  const role = (key) => data().roles.find(r => r.key === key) || null;
  const pl = (R, id) => R.players.find(x => x.id === id) || null;
  const agent = (R, id) => { const p = pl(R, id); return p && p.agent_code ? `AGENT ${p.agent_code}` : (p ? p.nickname : '알 수 없음'); };
  const restricted = (R) => R.settings.admin_plays && ['LOBBY', 'READY', 'ACTIVE'].includes(R.status);
  const ctxOk = (R, tags) => (tags || []).every(t => R.settings.ctx[t] !== false);
  const eligiblePool = (R, n) => R.pool.filter(m => m.active && m.min_people <= n - 1 && ctxOk(R, m.tags));
  const eligibleEm = (R, n) => data().emergency.filter(e => e.active && e.min_people <= n - 1 && ctxOk(R, e.tags));
  const bump = (R) => { R.version = (R.version || 0) + 1; };
  function notice(R, t, kind, txt) { R.notices.push({ at: t, kind, text: txt }); if (R.notices.length > 200) R.notices.splice(0, R.notices.length - 200); }
  function plog(p, t, kind, txt) { p.log.push({ at: t, kind, text: txt }); if (p.log.length > 400) p.log.splice(0, p.log.length - 400); }

  function byToken(R, token) { if (!token) return null; const h = hash('t:' + token); return R.players.find(x => x.session_hash === h) || null; }
  const isAdmin = (R, tok) => !!tok && R.admin_token_hash === hash('a:' + tok);
  function needPlayer(R, p) { const me = byToken(R, p.token); if (!me) fail('인증 정보가 올바르지 않습니다.'); return me; }
  function needAdmin(R, p) { if (!isAdmin(R, p.admin)) fail('관리자 권한이 없습니다.'); }
  const needStatus = (R, list, msg) => { if (!list.includes(R.status)) fail(msg || '지금은 할 수 없는 작전입니다.'); };

  /* ======================= tick (모든 호출 앞) ======================= */
  /** 돌발 미션 마감/자동 발동, 종료 경고, 게임 종료를 시간에 맞춰 처리 */
  function tick(R, t) {
    if (R.status !== 'ACTIVE') return false;
    let ch = false;
    for (const ep of R.eps) if (ep.status === 'IN_PROGRESS' && ep.ends_at <= t) { ep.status = 'EXPIRED'; ch = true; }
    for (const ev of R.events) if (ev.status === 'ACTIVE' && ev.ends_at <= t) { ev.status = 'CLOSED'; ch = true; }
    if (!R.events.some(e => e.status === 'ACTIVE') && t < R.ends_at) {
      const nx = R.events.filter(e => e.status === 'SCHEDULED' && e.scheduled_at != null && e.scheduled_at <= t).sort((a, b) => a.seq - b.seq)[0];
      if (nx) { fireEvent(R, nx, t, 'auto'); ch = true; }
    }
    const left = R.ends_at - t;
    if (left <= 30 * MIN && !R.warned.w30) { R.warned.w30 = true; notice(R, t, 'warning', '작전 종료 30분 전'); ch = true; }
    if (left <= 10 * MIN && !R.warned.w10) { R.warned.w10 = true; notice(R, t, 'warning', '작전 종료 10분 전'); ch = true; }
    if (t >= R.ends_at) { endGame(R, t); ch = true; }
    if (ch) bump(R);
    return ch;
  }

  /** 돌발 미션 1개 선택 (참가자별로 서로 다르게) */
  function pickEm(R, p, pool, usedThis) {
    const had = new Set(R.eps.filter(e => e.player_id === p.id).map(e => e.code));
    let best = null, bs = Infinity;
    for (const m of pool) {
      const s = (had.has(m.code) ? 100 : 0) + (usedThis[m.code] ? 10 : 0) + rnd() * 5;
      if (s < bs) { bs = s; best = m; }
    }
    return best;
  }

  /** 돌발 이벤트 발동 (API §5.7) */
  function fireEvent(R, ev, t, by) {
    ev.status = 'ACTIVE'; ev.started_at = t; ev.triggered_by = by;
    const pool = eligibleEm(R, R.players.length); const used = {}; let maxEnd = t;
    for (const p of R.players) {
      let m = null;
      if (p.prophecy_code) { m = data().emergency.find(x => x.code === p.prophecy_code) || null; p.prophecy_code = null; }
      if (!m) m = pickEm(R, p, pool, used);
      if (!m) continue;
      used[m.code] = (used[m.code] || 0) + 1;
      const end = t + m.limit_min * MIN; maxEnd = Math.max(maxEnd, end);
      R.eps.push({ id: uuid(), event_id: ev.id, player_id: p.id, code: m.code, content: m.content, reward: m.reward,
        needs_target: !!m.needs_target, started_at: t, ends_at: end, status: 'IN_PROGRESS', report: null });
      plog(p, t, 'emergency', `긴급 지령 #${ev.seq} 수신`);
    }
    ev.ends_at = maxEnd;
    notice(R, t, 'emergency', `긴급 지령 #${ev.seq} 발령`);
  }

  /** 게임 종료 처리 (API §5.9) */
  function endGame(R, t) {
    for (const ev of R.events) { if (ev.status === 'ACTIVE') ev.status = 'CLOSED'; else if (ev.status === 'SCHEDULED') ev.status = 'CANCELLED'; }
    for (const ep of R.eps) if (ep.status === 'IN_PROGRESS') ep.status = 'EXPIRED';
    for (const pm of R.pms) if (pm.status === 'ASSIGNED' || pm.status === 'IN_PROGRESS') pm.status = 'EXPIRED';
    R.ended_at = t; R.status = 'REVIEW';
    notice(R, t, 'phase', '작전 종료 — 판정 단계');
  }

  /* ======================= 방 · 인증 ======================= */
  function createRoom(db, p, t) {
    const name = text(p.name, 1, 30, '작전명');
    const pw = str(p.admin_password);
    if (pw.length < 4 || pw.length > 30) fail('관리자 비밀번호는 4~30자로 입력하세요.');
    let code;
    do { code = ''; for (let i = 0; i < 6; i++) code += ALPHA[Math.floor(rnd() * ALPHA.length)]; } while (db.rooms[code]);
    const admin = rtoken();
    const R = {
      id: uuid(), code, name, status: 'LOBBY', settings: normSettings(p.settings), version: 1,
      admin_hash: hash(code + ':' + pw), admin_token_hash: hash('a:' + admin),
      created_at: t, started_at: null, ends_at: null, ended_at: null, finished_at: null,
      warned: { w30: false, w10: false }, results: null, chain: [],
      pool: data().missions.map(m => Object.assign({ id: uuid() }, JSON.parse(JSON.stringify(m)))),
      players: [], targets: {}, pms: [], snipes: [], skills: [], events: [], eps: [], notices: [], score_events: [],
    };
    notice(R, t, 'system', '작전 개설');
    db.rooms[code] = R;
    return { ok: true, room: code, admin };
  }

  function adminLogin(R, p) {
    if (hash(R.code + ':' + str(p.password)) !== R.admin_hash) fail('관리자 인증에 실패했습니다.');
    const admin = rtoken(); R.admin_token_hash = hash('a:' + admin);
    return { ok: true, admin };
  }

  function join(R, p, t) {
    if (R.status !== 'LOBBY') fail('참가 모집이 마감되었습니다.');
    const nick = str(p.nickname).replace(/\s+/g, ' ').trim();
    if (!nick || nick.length > 12) fail('닉네임은 1~12자로 입력하세요.');
    if (R.players.some(x => x.nickname.toLowerCase() === nick.toLowerCase())) fail('이미 사용 중인 닉네임입니다.');
    if (R.players.length >= R.settings.max_players) fail('정원이 가득 찼습니다.');
    let asAdmin = false;
    if (p.admin) {
      if (!isAdmin(R, p.admin)) fail('관리자 권한이 없습니다.');
      if (!R.settings.admin_plays) fail('관리자 참가가 꺼져 있습니다.');
      if (R.players.some(x => x.is_admin)) fail('관리자 요원이 이미 등록되어 있습니다.');
      asAdmin = true;
    }
    const avatar = /^a([1-9]|1[0-2])$/.test(str(p.avatar)) ? p.avatar : 'a1';
    let code = ''; for (let i = 0; i < 6; i++) code += Math.floor(rnd() * 10);
    if (/^\d{4,6}$/.test(str(p.pin))) code = str(p.pin); // 오프라인: 본인이 정한 PIN 허용
    const token = rtoken();
    const me = {
      id: uuid(), nickname: nick, avatar, agent_code: null, is_admin: asAdmin, ready: false, intro_seen: false,
      session_hash: hash('t:' + token), recovery_hash: hash('r:' + code), failed: 0, locked_until: 0,
      job_key: null, job_uses_left: 0, snipes_left: 0, swaps_left: 0, prophecy_code: null, thief_target_id: null,
      joined_at: t, last_seen: t, log: [],
    };
    plog(me, t, 'system', '요원 등록 완료');
    R.players.push(me); bump(R);
    return { ok: true, token, recovery_code: code, player_id: me.id };
  }

  function recover(R, p, t) {
    const nick = str(p.nickname).replace(/\s+/g, ' ').trim().toLowerCase();
    const me = R.players.find(x => x.nickname.toLowerCase() === nick);
    if (me && me.locked_until > t) fail('인증 시도가 너무 많습니다. 잠시 후 다시 시도하세요.');
    if (!me || me.recovery_hash !== hash('r:' + str(p.recovery_code).trim())) {
      if (me) { me.failed++; if (me.failed >= 5) { me.failed = 0; me.locked_until = t + 10 * MIN; } }
      fail('닉네임 또는 인증 코드가 올바르지 않습니다.');
    }
    me.failed = 0;
    const token = rtoken(); me.session_hash = hash('t:' + token); me.last_seen = t;
    return { ok: true, token, player_id: me.id };
  }

  /* ======================= 시작 (API §7) ======================= */
  function pickMission(cands, mine, use, cuse) {
    let best = null, bs = Infinity;
    for (const m of cands) {
      const s = (use[m.code] || 0) * 100 + (mine.some(y => y.category === m.category) ? 40 : 0) + (cuse[m.category] || 0) * 3 + rnd() * 10;
      if (s < bs) { bs = s; best = m; }
    }
    return best;
  }
  function newPm(p, m, slot, t) {
    const w = m.word_type && data().words[m.word_type] ? pick(data().words[m.word_type]) : null;
    return { id: uuid(), player_id: p.id, room_mission_id: m.id, code: m.code, slot, difficulty: m.difficulty, points: m.points,
      content: m.content, needs_target: !!m.needs_target, consent: !!m.consent, keyword: m.keyword || '', category: m.category || 'custom',
      word: w, status: 'ASSIGNED', assigned_at: t, opened_at: null, report: null, photo: null, submitted_at: null,
      judged_at: null, replaced_at: null, is_double: false, ghost_at: null, nullified_by: null };
  }

  function start(R, t) {
    needStatus(R, ['READY'], '참가 마감 후 시작할 수 있습니다.');
    const P = R.players, n = P.length;
    if (n < 4) fail('최소 4명이 필요합니다.');
    if (P.some(x => !x.ready)) fail('모든 요원이 준비 완료해야 합니다.');
    const E = eligiblePool(R, n);
    const D = [1, 2, 3, 1, 2, 3].slice(0, R.settings.mission_count);
    for (const d of [1, 2, 3]) {
      if (E.filter(m => m.difficulty === d).length < D.filter(x => x === d).length) fail(`「${DIFF_NAME[d]}」 미션이 부족합니다.`);
    }
    // 1) 요원 코드
    const nums = shuffle(P.map((_, i) => i + 1));
    P.forEach((p, i) => { p.agent_code = String(nums[i]).padStart(3, '0'); });
    // 2) 비밀 타깃: Fisher–Yates 후 순환 연결
    const order = shuffle(P.slice()); R.targets = {}; R.chain = order.map(x => x.id);
    order.forEach((p, i) => { R.targets[p.id] = order[(i + 1) % n].id; });
    // 3) 비밀 직업
    if (R.settings.jobs_on) {
      let deck = []; while (deck.length < n) deck = deck.concat(shuffle(data().roles.map(r => r.key)));
      shuffle(P.slice()).forEach((p, i) => { p.job_key = deck[i]; p.job_uses_left = role(deck[i]).uses; });
    } else P.forEach(p => { p.job_key = null; p.job_uses_left = 0; });
    // 4) 저격권·교체권
    P.forEach(p => { p.snipes_left = R.settings.snipes; p.swaps_left = R.settings.swaps; p.prophecy_code = null; p.thief_target_id = null; p.intro_seen = false; });
    // 5) 기본 미션
    const use = {}, cuse = {}; R.pms = [];
    for (const p of shuffle(P.slice())) {
      const mine = [];
      D.forEach((d, i) => {
        const m = pickMission(E.filter(x => x.difficulty === d && !mine.some(y => y.code === x.code)), mine, use, cuse);
        mine.push(m); use[m.code] = (use[m.code] || 0) + 1; cuse[m.category] = (cuse[m.category] || 0) + 1;
        R.pms.push(newPm(p, m, i + 1, t));
      });
    }
    // 6) 시간
    R.started_at = t; R.ended_at = null;
    R.ends_at = (R.settings.end_at && R.settings.end_at > t + 10 * MIN) ? R.settings.end_at : t + R.settings.duration_min * MIN;
    R.warned = { w30: R.ends_at - t <= 30 * MIN, w10: R.ends_at - t <= 10 * MIN };
    // 7) 돌발 미션 일정
    R.events = []; R.eps = [];
    if (R.settings.emergency_on && R.settings.emergency_count > 0) {
      const K = R.settings.emergency_count, span = R.ends_at - t;
      const times = [];
      for (let i = 0; i < K; i++) times.push(R.settings.emergency_auto ? Math.round(t + span * (0.15 + 0.70 * (i + rnd()) / K)) : null);
      if (R.settings.emergency_auto) times.sort((a, b) => a - b);
      times.forEach((s, i) => R.events.push({ id: uuid(), seq: i + 1, status: 'SCHEDULED', scheduled_at: s, started_at: null, ends_at: null, triggered_by: null }));
    }
    R.snipes = []; R.skills = []; R.results = null; R.score_events = [];
    R.status = 'ACTIVE';
    notice(R, t, 'phase', '작전 개시');
    for (const p of P) {
      plog(p, t, 'system', `요원 코드 발급 — AGENT ${p.agent_code}`);
      plog(p, t, 'system', '비밀 타깃 배정');
      plog(p, t, 'mission', `기본 미션 ${D.length}개 지급`);
      if (p.job_key) plog(p, t, 'skill', `비밀 직업 배정 — ${role(p.job_key).name}`);
    }
  }

  /* ======================= 참가자 동작 ======================= */
  function myPm(R, me, id) { const pm = R.pms.find(x => x.id === id && x.player_id === me.id); if (!pm) fail('미션을 찾을 수 없습니다.'); return pm; }

  function reportMission(R, me, p, t) {
    needStatus(R, ['ACTIVE']);
    const pm = myPm(R, me, p.pm_id);
    if (!['ASSIGNED', 'IN_PROGRESS'].includes(pm.status)) fail('이미 보고했거나 수행할 수 없는 미션입니다.');
    const content = text(p.content, 1, 500, '수행 내용');
    let pa = Number(p.performed_at) || t; pa = Math.max(R.started_at - MIN, Math.min(t + MIN, pa));
    const others = new Set(R.players.filter(x => x.id !== me.id).map(x => x.id));
    const related = [...new Set((Array.isArray(p.related) ? p.related : []).filter(id => others.has(id)))];
    const witness = others.has(p.witness) ? p.witness : null;
    let photo = null;
    if (p.photo) {
      if (typeof p.photo !== 'string' || !p.photo.startsWith('data:image/') || p.photo.length > 400000) fail('사진 형식이나 크기가 올바르지 않습니다.');
      photo = p.photo;
    }
    pm.status = 'SUBMITTED'; pm.submitted_at = t; pm.photo = photo;
    pm.report = { content, performed_at: pa, related, witness, has_photo: !!photo, submitted_at: t };
    plog(me, t, 'mission', `미션 #${pm.slot} 성공 보고`);
    bump(R); return { ok: true };
  }

  function replaceMission(R, me, p, t) {
    needStatus(R, ['ACTIVE']);
    const pm = myPm(R, me, p.pm_id);
    if (me.swaps_left <= 0) fail('미션 교체권이 없습니다.');
    if (!['ASSIGNED', 'IN_PROGRESS'].includes(pm.status)) fail('이미 보고했거나 교체할 수 없는 미션입니다.');
    if (pm.is_double || pm.ghost_at != null) fail('특수 능력이 적용된 미션은 교체할 수 없습니다.');
    const ever = new Set(R.pms.filter(x => x.player_id === me.id).map(x => x.code));
    const live = R.pms.filter(x => x.status !== 'REPLACED');
    const use = {}, cuse = {};
    for (const x of live) { use[x.code] = (use[x.code] || 0) + 1; cuse[x.category] = (cuse[x.category] || 0) + 1; }
    const mine = live.filter(x => x.player_id === me.id && x.id !== pm.id);
    const cands = eligiblePool(R, R.players.length).filter(m => m.difficulty === pm.difficulty && !ever.has(m.code));
    const m = pickMission(cands, mine, use, cuse);
    if (!m) fail('교체 가능한 미션이 없습니다.');
    pm.status = 'REPLACED'; pm.replaced_at = t;
    const nw = newPm(me, m, pm.slot, t); R.pms.push(nw);
    me.swaps_left--;
    plog(me, t, 'mission', `미션 #${pm.slot} 교체 — 새 기밀문서 수령`);
    bump(R); return { ok: true, pm_id: nw.id };
  }

  function snipe(R, me, p, t) {
    if (R.status === 'REVIEW' || R.status === 'FINISHED') fail('게임이 종료되어 저격할 수 없습니다.');
    needStatus(R, ['ACTIVE']);
    const rid = str(p.request_id).slice(0, 80);
    if (rid) { const prev = R.snipes.find(s => s.sniper_id === me.id && s.request_id === rid); if (prev) return { ok: true, snipe_id: prev.id, duplicate: true }; }
    if (p.target === me.id) fail('자기 자신은 저격할 수 없습니다.');
    const tg = pl(R, p.target); if (!tg) fail('저격 대상을 선택하세요.');
    if (me.snipes_left <= 0) fail('남은 저격권이 없습니다.');
    const s = { id: uuid(), sniper_id: me.id, target_id: tg.id, suspicious: text(p.suspicious, 1, 300, '의심 행동'),
      guess: text(p.guess, 1, 300, '예상 미션'), evidence: text(p.evidence, 0, 300, '저격 근거'),
      request_id: rid || uuid(), created_at: t, judged: false, matched_pm_id: null };
    R.snipes.push(s); me.snipes_left--;
    plog(me, t, 'snipe', `AGENT ${tg.agent_code} 저격 제출`);
    bump(R); return { ok: true, snipe_id: s.id };
  }

  /** 특수 능력 사용 (API §8) */
  function useSkill(R, me, p, t) {
    needStatus(R, ['ACTIVE']);
    const rid = str(p.request_id).slice(0, 80);
    if (rid) { const prev = R.skills.find(s => s.player_id === me.id && s.request_id === rid); if (prev) return { ok: true, result: prev.result_text, duplicate: true }; }
    if (!me.job_key) fail('비밀 직업이 없습니다.');
    const r = role(me.job_key);
    if (r.kind === 'auto') fail('자동으로 발동되는 능력입니다.');
    if (me.job_uses_left <= 0) fail('이미 사용한 능력입니다.');
    let target = null, tpm = null, result = '';
    if (r.kind === 'player') {
      target = pl(R, p.target);
      if (!target) fail('대상을 선택하세요.');
      if (target.id === me.id) fail('자기 자신에게는 쓸 수 없습니다.');
    }
    if (r.kind === 'mission') { if (!p.pm_id) fail('대상을 선택하세요.'); tpm = myPm(R, me, p.pm_id); }
    switch (me.job_key) {
      case 'ASSASSIN': {
        const c = R.pms.filter(x => x.player_id === target.id && !['REPLACED', 'EXPIRED'].includes(x.status) && !x.nullified_by);
        if (!c.length) fail('무효화할 미션이 없습니다.');
        tpm = pick(c); tpm.nullified_by = me.id;
        result = `AGENT ${target.agent_code}의 미션 하나에 암살 표식을 남겼습니다. 결과는 최종 공개 때 반영됩니다.`; break;
      }
      case 'DETECTIVE': {
        const c = R.pms.filter(x => x.player_id === target.id && ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED'].includes(x.status));
        if (!c.length) fail('확인할 미션이 없습니다.');
        tpm = pick(c); result = `AGENT ${target.agent_code}의 미션 키워드: 「${tpm.keyword || '???'}」`; break;
      }
      case 'THIEF':
        me.thief_target_id = target.id;
        result = `AGENT ${target.agent_code}를 표적으로 지정했습니다. 결과는 최종 공개 때 반영됩니다.`; break;
      case 'PROPHET': {
        if (!R.events.some(e => e.status === 'SCHEDULED')) fail('예언할 돌발 미션이 없습니다.');
        const m = pickEm(R, me, eligibleEm(R, R.players.length), {});
        if (!m) fail('예언할 돌발 미션이 없습니다.');
        me.prophecy_code = m.code;
        result = `다음 돌발 미션: 「${m.content}」 (제한 ${m.limit_min}분, +${m.reward})`; break;
      }
      case 'DOUBLE':
        if (!['ASSIGNED', 'IN_PROGRESS'].includes(tpm.status)) fail('성공 보고 전 미션만 지정할 수 있습니다.');
        tpm.is_double = true; result = `미션 #${tpm.slot} 점수 2배 적용 대기`; break;
      case 'HACKER': me.swaps_left++; result = '미션 교체권 +1'; break;
      case 'SNIPER': me.snipes_left++; result = '저격권 +1'; break;
      case 'GHOST':
        if (['REPLACED', 'EXPIRED'].includes(tpm.status)) fail('지정할 수 없는 미션입니다.');
        tpm.ghost_at = t; result = `미션 #${tpm.slot} 유령 위장 완료`; break;
      default: fail('알 수 없는 능력입니다.');
    }
    me.job_uses_left--;
    R.skills.push({ id: uuid(), player_id: me.id, skill_key: me.job_key, target_player_id: target ? target.id : null,
      target_pm_id: tpm ? tpm.id : null, result_text: result, request_id: rid || uuid(), created_at: t });
    plog(me, t, 'skill', `${r.name} 능력 사용`);
    bump(R); return { ok: true, result };
  }

  function reportEmergency(R, me, p, t) {
    needStatus(R, ['ACTIVE']);
    const ep = R.eps.find(x => x.id === p.ep_id && x.player_id === me.id);
    if (!ep) fail('돌발 미션을 찾을 수 없습니다.');
    if (ep.status !== 'IN_PROGRESS' || t >= ep.ends_at) fail('제한 시간이 종료되었습니다.');
    ep.report = { content: text(p.content, 1, 300, '수행 내용'), submitted_at: t };
    ep.status = 'SUBMITTED';
    plog(me, t, 'emergency', '긴급 지령 성공 보고');
    bump(R); return { ok: true };
  }

  /* ======================= 관리자 동작 ======================= */
  function judgeAllowed(R) {
    if (R.status === 'REVIEW') return;
    if (R.status === 'ACTIVE' && !R.settings.admin_plays) return;
    fail('지금은 판정할 수 없습니다.');
  }

  function judgeSnipe(R, p, t) {
    needStatus(R, ['REVIEW'], '판정 단계에서만 저격을 판정할 수 있습니다.');
    const s = R.snipes.find(x => x.id === p.snipe_id); if (!s) fail('저격 기록을 찾을 수 없습니다.');
    if (!p.matched_pm_id) { s.judged = true; s.matched_pm_id = null; bump(R); return { ok: true }; }
    const pm = R.pms.find(x => x.id === p.matched_pm_id && x.player_id === s.target_id);
    if (!pm) fail('저격 대상의 미션이 아닙니다.');
    if (!(pm.assigned_at <= s.created_at && (pm.replaced_at == null || pm.replaced_at > s.created_at))) fail('저격 시점에 유효한 미션이 아닙니다.');
    if (R.snipes.some(x => x.id !== s.id && x.sniper_id === s.sniper_id && x.matched_pm_id === pm.id)) fail('같은 미션에 대한 중복 저격입니다.');
    s.judged = true; s.matched_pm_id = pm.id; bump(R); return { ok: true };
  }

  function pendingCounts(R) {
    return { missions: R.pms.filter(x => x.status === 'SUBMITTED').length,
      emergencies: R.eps.filter(x => x.status === 'SUBMITTED').length,
      snipes: R.snipes.filter(x => !x.judged).length };
  }

  /** 점수 산정 (API §10, 결정적) */
  function compute(R, t) {
    const P = R.players;
    const A = {}; P.forEach(p => { A[p.id] = { mission: 0, double: 0, emergency: 0, snipe: 0, thief: 0, success_count: 0, hard_success: 0,
      snipe_hits: 0, snipe_misses: 0, times_sniped: 0, emergency_success: 0 }; });
    const SE = []; const ev = (pid, type, ref, pts, d) => SE.push({ player_id: pid, event_type: type, ref_id: ref, points: pts, description: d, created_at: t });
    const uses = {}; P.forEach(p => { uses[p.id] = R.skills.filter(s => s.player_id === p.id).map(s => ({ at: s.created_at, text: s.result_text })); });
    // 2) 돌발 미션
    for (const ep of R.eps) if (ep.status === 'APPROVED') { A[ep.player_id].emergency += ep.reward; A[ep.player_id].emergency_success++; ev(ep.player_id, 'EMERGENCY', ep.id, ep.reward, '돌발 미션 성공'); }
    // 3~4) 저격 판정 + 방패·유령
    const exposed = {}, ghostUsed = {}, shieldUsed = {}; const snipesOut = [];
    const sorted = R.snipes.slice().sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const s of sorted) {
      A[s.target_id].times_sniped++;
      const pm = s.matched_pm_id ? R.pms.find(x => x.id === s.matched_pm_id) : null;
      let result, pts = 0;
      if (!pm) { result = 'MISS'; pts = SNIPE_MISS; }
      else if (exposed[pm.id]) result = 'DUPLICATE';
      else if (pm.ghost_at != null && pm.ghost_at <= s.created_at && !ghostUsed[pm.id]) {
        result = 'BLOCKED_GHOST'; ghostUsed[pm.id] = true;
        uses[s.target_id].push({ at: s.created_at, text: `유령 위장 발동 — ${agent(R, s.sniper_id)}의 저격 무효` });
      } else if (pl(R, s.target_id).job_key === 'SHIELD' && !shieldUsed[s.target_id]) {
        result = 'BLOCKED_SHIELD'; shieldUsed[s.target_id] = true;
        uses[s.target_id].push({ at: s.created_at, text: `방패 발동 — ${agent(R, s.sniper_id)}의 저격 방어` });
      } else { result = 'HIT'; pts = SNIPE_HIT; exposed[pm.id] = s.sniper_id; }
      snipesOut.push({ id: s.id, sniper_id: s.sniper_id, target_id: s.target_id, suspicious: s.suspicious, guess: s.guess,
        evidence: s.evidence, created_at: s.created_at, actual: pm ? pm.content : null, result, points: pts });
    }
    // 5~7) 미션 최종 상태, 암살, 더블
    const codeOf = (id) => (pl(R, id) || {}).agent_code || '';
    const pmsSorted = R.pms.slice().sort((a, b) => codeOf(a.player_id).localeCompare(codeOf(b.player_id)) || (a.slot - b.slot) || (a.assigned_at - b.assigned_at));
    const missionsOut = [];
    for (const pm of pmsSorted) {
      let final, points = 0;
      if (pm.status === 'REPLACED') final = 'REPLACED';
      else if (exposed[pm.id]) final = 'EXPOSED';
      else if (pm.nullified_by) final = 'NULLIFIED';
      else if (pm.status === 'APPROVED') { final = 'SUCCESS'; points = pm.points; }
      else if (pm.status === 'REJECTED') final = 'REJECTED';
      else final = 'EXPIRED';
      if (final === 'SUCCESS') {
        const a = A[pm.player_id]; a.mission += points; a.success_count++; if (pm.difficulty === 3) a.hard_success++;
        ev(pm.player_id, 'MISSION', pm.id, points, `미션 #${pm.slot} 성공`);
        if (pm.is_double) { a.double += points; ev(pm.player_id, 'DOUBLE', pm.id, points, '더블 요원 2배'); }
      }
      if (final === 'NULLIFIED') uses[pm.nullified_by].push({ at: t, text: `암살 성공 — ${agent(R, pm.player_id)}의 미션 「${pm.content}」 무효화` });
      missionsOut.push({ player_id: pm.player_id, slot: pm.slot, code: pm.code, difficulty: pm.difficulty, content: pm.content, word: pm.word,
        final, points, double: !!pm.is_double, exposed_by: exposed[pm.id] || null,
        report: pm.report ? { content: pm.report.content, performed_at: pm.report.performed_at } : null });
    }
    // 8) 저격 점수
    for (const s of snipesOut) {
      if (s.result === 'HIT') { A[s.sniper_id].snipe += s.points; A[s.sniper_id].snipe_hits++; ev(s.sniper_id, 'SNIPE_HIT', s.id, s.points, '저격 성공'); }
      if (s.result === 'MISS') { A[s.sniper_id].snipe += s.points; A[s.sniper_id].snipe_misses++; ev(s.sniper_id, 'SNIPE_MISS', s.id, s.points, '저격 실패'); }
    }
    // 9) 도둑 (6~7단계 점수 기준, 도둑끼리 영향 없음)
    const base = {}; P.forEach(p => { base[p.id] = A[p.id].mission + A[p.id].double; });
    const thefts = R.skills.filter(s => s.skill_key === 'THIEF' && s.target_player_id).sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : 1));
    for (const s of thefts) {
      const steal = Math.min(THIEF_MAX, Math.max(0, base[s.target_player_id]));
      A[s.player_id].thief += steal; A[s.target_player_id].thief -= steal;
      if (steal) { ev(s.player_id, 'THIEF_GAIN', s.id, steal, '도둑 강탈'); ev(s.target_player_id, 'THIEF_LOSS', s.id, -steal, '도둑 피해'); }
      uses[s.player_id].push({ at: t, text: `${agent(R, s.target_player_id)}에게서 ${steal}점 강탈` });
    }
    // 10) 합계 · 순위
    const rows = P.map(p => {
      const a = A[p.id]; const r = p.job_key ? role(p.job_key) : null;
      return { player_id: p.id, nickname: p.nickname, avatar: p.avatar, agent_code: p.agent_code, rank: 0,
        total: a.mission + a.double + a.emergency + a.snipe + a.thief,
        breakdown: { mission: a.mission, double: a.double, emergency: a.emergency, snipe: a.snipe, thief: a.thief },
        success_count: a.success_count, hard_success: a.hard_success, snipe_hits: a.snipe_hits, snipe_misses: a.snipe_misses,
        times_sniped: a.times_sniped, emergency_success: a.emergency_success, skill_net: a.double + a.thief,
        job: r ? { key: r.key, name: r.name, en: r.en } : null, target_id: R.targets[p.id] || null };
    });
    const key = (x) => [x.total, x.success_count, x.snipe_hits, x.hard_success];
    const better = (a, b) => { const ka = key(a), kb = key(b); for (let i = 0; i < 4; i++) if (ka[i] !== kb[i]) return ka[i] > kb[i]; return false; };
    rows.forEach(r => { r.rank = 1 + rows.filter(o => better(o, r)).length; });
    rows.sort((a, b) => (a.rank - b.rank) || str(a.agent_code).localeCompare(str(b.agent_code)));
    // 특별상
    const awards = [];
    const award = (k, title, val, cond, desc) => {
      const vals = rows.map(val); const best = k === 'INVISIBLE' ? Math.min(...vals) : Math.max(...vals);
      if (!cond(best)) return;
      awards.push({ key: k, title, desc: desc(best), player_ids: rows.filter(r => val(r) === best).map(r => r.player_id) });
    };
    if (rows.length) {
      awards.push({ key: 'LEGEND', title: '전설의 요원', desc: `최종 ${rows[0].total}점`, player_ids: rows.filter(r => r.rank === 1).map(r => r.player_id) });
      award('SHARPSHOOTER', '명사수상', r => r.snipe_hits, v => v >= 1, v => `저격 성공 ${v}회`);
      award('WRONG_TREE', '헛다리상', r => r.snipe_misses, v => v >= 1, v => `저격 실패 ${v}회`);
      if (R.snipes.length) award('INVISIBLE', '투명인간상', r => r.times_sniped, () => true, v => `저격당한 횟수 ${v}회`);
      award('PUBLIC_ENEMY', '공공의 적', r => r.times_sniped, v => v >= 1, v => `저격당한 횟수 ${v}회`);
      award('FIRST_RESPONDER', '긴급 출동상', r => r.emergency_success, v => v >= 1, v => `돌발 미션 성공 ${v}회`);
      award('PERFECTIONIST', '미션 집착상', r => r.success_count, v => v >= 1, v => `기본 미션 성공 ${v}개`);
      award('PLOT_TWIST', '반전의 주인공', r => r.skill_net, v => v > 0, v => `특수 능력으로 +${v}점`);
    }
    const jobs = rows.map(r => ({ player_id: r.player_id, job: r.job, uses: uses[r.player_id].sort((a, b) => a.at - b.at) }));
    const emergencies = R.eps.slice().sort((a, b) => a.started_at - b.started_at)
      .map(ep => ({ player_id: ep.player_id, seq: (R.events.find(e => e.id === ep.event_id) || {}).seq || 0, content: ep.content, status: ep.status, reward: ep.reward }));
    return { results: { computed_at: t, ranking: rows, missions: missionsOut, chain: R.chain.slice(), snipes: snipesOut, jobs, emergencies, awards }, score_events: SE };
  }

  function adminOp(R, p, t, op) {
    needAdmin(R, p);
    const S = R.settings;
    switch (op) {
      case 'admin_lock':
        needStatus(R, ['LOBBY']);
        if (R.players.length < 4) fail('최소 4명이 필요합니다.');
        if (R.players.some(x => !x.ready)) fail('모든 요원이 준비 완료해야 합니다.');
        R.status = 'READY'; notice(R, t, 'phase', '참가 마감 — 작전 개시 대기'); break;
      case 'admin_unlock':
        needStatus(R, ['READY']); R.status = 'LOBBY'; notice(R, t, 'phase', '참가 모집 재개'); break;
      case 'admin_kick': {
        needStatus(R, ['LOBBY', 'READY'], '게임 시작 후에는 참가자를 제거할 수 없습니다.');
        const i = R.players.findIndex(x => x.id === p.player_id); if (i < 0) fail('참가자를 찾을 수 없습니다.');
        R.players.splice(i, 1);
        if (R.status === 'READY' && R.players.length < 4) R.status = 'LOBBY';
        break;
      }
      case 'admin_settings': {
        needStatus(R, ['LOBBY', 'READY'], '게임 시작 전에만 설정을 바꿀 수 있습니다.');
        const x = Object.assign({}, p.settings || {}); delete x.admin_plays;
        const ns = normSettings(x, S); ns.admin_plays = S.admin_plays;
        if (ns.max_players < R.players.length) fail('현재 인원보다 적게 설정할 수 없습니다.');
        R.settings = ns; break;
      }
      case 'admin_mission_upsert': {
        needStatus(R, ['LOBBY', 'READY'], '게임 시작 전에만 미션을 편집할 수 있습니다.');
        const m = p.mission || {};
        const d = int(m.difficulty, 1, 3, 1);
        const tags = (Array.isArray(m.tags) ? m.tags : []).filter(x => ['food', 'song', 'photo', 'touch'].includes(x));
        const fields = { difficulty: d, points: d * 100, content: text(m.content, 2, 120, '미션 내용'), needs_target: !!m.needs_target,
          min_people: int(m.min_people, 1, 19, 1), tags, consent: tags.includes('touch'), keyword: text(m.keyword, 0, 20, '키워드'),
          active: m.active === undefined ? true : !!m.active };
        if (m.id) {
          const ex = R.pool.find(x => x.id === m.id); if (!ex) fail('미션을 찾을 수 없습니다.');
          Object.assign(ex, fields);
        } else {
          let k = 1; while (R.pool.some(x => x.code === 'C' + String(k).padStart(2, '0'))) k++;
          R.pool.push(Object.assign({ id: uuid(), code: 'C' + String(k).padStart(2, '0'), category: 'custom', word_type: null }, fields));
        }
        break;
      }
      case 'admin_mission_delete': {
        needStatus(R, ['LOBBY', 'READY'], '게임 시작 전에만 미션을 편집할 수 있습니다.');
        const i = R.pool.findIndex(x => x.id === p.id); if (i < 0) fail('미션을 찾을 수 없습니다.');
        R.pool.splice(i, 1); break;
      }
      case 'admin_start': start(R, t); break;
      case 'admin_emergency': {
        needStatus(R, ['ACTIVE']);
        if (!S.emergency_on) fail('돌발 미션이 꺼져 있습니다.');
        if (R.events.some(e => e.status === 'ACTIVE')) fail('이미 돌발 미션이 진행 중입니다.');
        const nx = R.events.filter(e => e.status === 'SCHEDULED').sort((a, b) => a.seq - b.seq)[0];
        if (!nx) fail('남은 돌발 미션이 없습니다.');
        fireEvent(R, nx, t, 'admin'); break;
      }
      case 'admin_end': needStatus(R, ['ACTIVE']); endGame(R, t); break;
      case 'admin_extend': {
        needStatus(R, ['ACTIVE']);
        const m = int(p.minutes, -120, 600, 0); if (!m) fail('연장할 시간을 입력하세요.');
        const ne = R.ends_at + m * MIN; if (ne < t + MIN) fail('종료 시각이 너무 이릅니다.');
        R.ends_at = ne; R.warned = { w30: ne - t <= 30 * MIN, w10: ne - t <= 10 * MIN };
        notice(R, t, 'system', `작전 시간 ${m > 0 ? '+' : ''}${m}분 조정`); break;
      }
      case 'admin_judge_mission': {
        judgeAllowed(R);
        const pm = R.pms.find(x => x.id === p.pm_id); if (!pm) fail('미션을 찾을 수 없습니다.');
        if (!['SUBMITTED', 'APPROVED', 'REJECTED'].includes(pm.status)) fail('판정할 수 있는 보고가 아닙니다.');
        pm.status = p.approve ? 'APPROVED' : 'REJECTED'; pm.judged_at = t; break;
      }
      case 'admin_judge_emergency': {
        judgeAllowed(R);
        const ep = R.eps.find(x => x.id === p.ep_id); if (!ep) fail('돌발 미션 보고를 찾을 수 없습니다.');
        if (!['SUBMITTED', 'APPROVED', 'REJECTED'].includes(ep.status)) fail('판정할 수 있는 보고가 아닙니다.');
        ep.status = p.approve ? 'APPROVED' : 'REJECTED'; break;
      }
      case 'admin_judge_snipe': return judgeSnipe(R, p, t);
      case 'admin_approve_all': {
        judgeAllowed(R);
        let a = 0, b = 0;
        for (const pm of R.pms) if (pm.status === 'SUBMITTED') { pm.status = 'APPROVED'; pm.judged_at = t; a++; }
        for (const ep of R.eps) if (ep.status === 'SUBMITTED') { ep.status = 'APPROVED'; b++; }
        bump(R); return { ok: true, approved_missions: a, approved_emergencies: b };
      }
      case 'admin_finalize': {
        needStatus(R, ['REVIEW']);
        const c = pendingCounts(R);
        if (c.missions || c.emergencies || c.snipes) fail(`판정이 끝나지 않았습니다 (미션 ${c.missions} · 돌발 ${c.emergencies} · 저격 ${c.snipes})`);
        const out = compute(R, t);
        R.results = out.results; R.score_events = out.score_events; R.status = 'FINISHED'; R.finished_at = t;
        notice(R, t, 'phase', '최종 결과 공개');
        break;
      }
      case 'admin_reset': {
        if (hash(R.code + ':' + str(p.password)) !== R.admin_hash) fail('관리자 인증에 실패했습니다.');
        Object.assign(R, { status: 'LOBBY', started_at: null, ends_at: null, ended_at: null, finished_at: null, results: null,
          chain: [], targets: {}, pms: [], snipes: [], skills: [], events: [], eps: [], notices: [], score_events: [], warned: { w30: false, w10: false } });
        R.players.forEach(x => Object.assign(x, { ready: false, intro_seen: false, agent_code: null, job_key: null, job_uses_left: 0,
          snipes_left: 0, swaps_left: 0, prophecy_code: null, thief_target_id: null, log: [] }));
        notice(R, t, 'system', '작전 초기화');
        break;
      }
      case 'admin_export': {
        if (restricted(R)) fail('게임 종료 후 열람할 수 있습니다.');
        const clone = JSON.parse(JSON.stringify(R));
        delete clone.admin_hash; delete clone.admin_token_hash;
        clone.players.forEach(x => { delete x.session_hash; delete x.recovery_hash; });
        clone.pms.forEach(x => { delete x.photo; });
        return { ok: true, data: clone };
      }
      default: fail('알 수 없는 요청입니다.');
    }
    bump(R); return { ok: true };
  }

  /* ======================= 뷰 (API §6) ======================= */
  function card(pm) {
    return { id: pm.id, slot: pm.slot, code: pm.code, difficulty: pm.difficulty, points: pm.points, content: pm.content,
      needs_target: pm.needs_target, consent: pm.consent, word: pm.word, status: pm.status, assigned_at: pm.assigned_at,
      opened_at: pm.opened_at, replaced_at: pm.replaced_at,
      report: pm.report ? Object.assign({}, pm.report) : null, double: !!pm.is_double, ghost: pm.ghost_at != null };
  }
  function emCard(R, ep) {
    const ev = R.events.find(e => e.id === ep.event_id) || {};
    return { id: ep.id, event_id: ep.event_id, seq: ev.seq || 0, code: ep.code, content: ep.content, reward: ep.reward,
      needs_target: ep.needs_target, started_at: ep.started_at, ends_at: ep.ends_at, status: ep.status, report: ep.report ? Object.assign({}, ep.report) : null };
  }
  const sortPms = (a, b) => (a.slot - b.slot) || (a.assigned_at - b.assigned_at);

  function meView(R, me) {
    const r = me.job_key ? role(me.job_key) : null;
    const tg = R.targets[me.id] ? pl(R, R.targets[me.id]) : null;
    const mine = R.pms.filter(x => x.player_id === me.id).sort(sortPms);
    const active = R.events.find(e => e.status === 'ACTIVE');
    const myEps = R.eps.filter(x => x.player_id === me.id).sort((a, b) => a.started_at - b.started_at);
    const cur = active ? myEps.find(x => x.event_id === active.id) : null;
    const pro = me.prophecy_code ? data().emergency.find(x => x.code === me.prophecy_code) : null;
    return {
      id: me.id, nickname: me.nickname, avatar: me.avatar, agent_code: me.agent_code, security_level: 9, is_admin: me.is_admin,
      ready: me.ready, intro_seen: me.intro_seen,
      job: r ? { key: r.key, name: r.name, en: r.en, desc: r.desc, kind: r.kind, uses_left: me.job_uses_left, max_uses: r.uses } : null,
      target: tg ? { id: tg.id, agent_code: tg.agent_code, nickname: tg.nickname, avatar: tg.avatar } : null,
      snipes_left: me.snipes_left, swaps_left: me.swaps_left,
      missions: mine.map(card),
      snipes: R.snipes.filter(s => s.sniper_id === me.id).map(s => ({ id: s.id, target_id: s.target_id, suspicious: s.suspicious, guess: s.guess, evidence: s.evidence, created_at: s.created_at })),
      skill_logs: R.skills.filter(s => s.player_id === me.id).map(s => ({ at: s.created_at, text: s.result_text })),
      emergency: cur ? emCard(R, cur) : null,
      emergency_history: myEps.filter(x => x !== cur).map(x => emCard(R, x)),
      prophecy: pro ? { content: pro.content, limit_min: pro.limit_min, reward: pro.reward } : null,
      log: me.log.slice(-200),
      score: { approved: mine.filter(x => x.status === 'APPROVED').reduce((s, x) => s + x.points, 0),
        pending: mine.filter(x => x.status === 'SUBMITTED').reduce((s, x) => s + x.points, 0) },
    };
  }

  function adminView(R, t) {
    const full = !restricted(R);
    const live = R.pms.filter(x => x.status !== 'REPLACED');
    const total = live.length, reported = live.filter(x => ['SUBMITTED', 'APPROVED', 'REJECTED'].includes(x.status)).length;
    const active = R.events.find(e => e.status === 'ACTIVE');
    const online = (x) => t - x.last_seen < 75000;
    const stats = {
      players: R.players.length, ready: R.players.filter(x => x.ready).length, online: R.players.filter(online).length,
      missions_total: total, missions_reported: reported,
      missions_in_progress: live.filter(x => x.status === 'IN_PROGRESS').length,
      missions_unopened: live.filter(x => x.status === 'ASSIGNED').length,
      completion_rate: total ? reported / total : 0,
      snipes_total: R.snipes.length, skills_used: R.skills.length,
      emergency: active ? { seq: active.seq, participants: R.eps.filter(x => x.event_id === active.id).length,
        submitted: R.eps.filter(x => x.event_id === active.id && x.status !== 'IN_PROGRESS' && x.status !== 'EXPIRED').length, ends_at: active.ends_at } : null,
      remaining_ms: R.status === 'ACTIVE' ? Math.max(0, R.ends_at - t) : null,
      pending: pendingCounts(R),
    };
    return {
      full, stats,
      missions_pool: ['LOBBY', 'READY'].includes(R.status) ? R.pool.map(m => ({ id: m.id, code: m.code, difficulty: m.difficulty, points: m.points,
        content: m.content, needs_target: m.needs_target, min_people: m.min_people, category: m.category, keyword: m.keyword,
        tags: m.tags.slice(), consent: m.consent, word_type: m.word_type, active: m.active })) : null,
      players: full ? R.players.map(x => {
        const r = x.job_key ? role(x.job_key) : null;
        return { id: x.id, nickname: x.nickname, avatar: x.avatar, agent_code: x.agent_code, is_admin: x.is_admin, ready: x.ready, online: online(x),
          job: r ? { key: r.key, name: r.name, en: r.en } : null, job_uses_left: x.job_uses_left, target_id: R.targets[x.id] || null,
          snipes_left: x.snipes_left, swaps_left: x.swaps_left,
          missions: R.pms.filter(m => m.player_id === x.id).sort(sortPms).map(m => Object.assign(card(m), { nullified: !!m.nullified_by, ghost_at: m.ghost_at })),
          skill_logs: R.skills.filter(s => s.player_id === x.id).map(s => ({ at: s.created_at, text: s.result_text })),
          log: x.log.slice(-200) };
      }) : null,
      snipes: full ? R.snipes.slice().sort((a, b) => a.created_at - b.created_at).map(s => ({ id: s.id, sniper_id: s.sniper_id, target_id: s.target_id,
        suspicious: s.suspicious, guess: s.guess, evidence: s.evidence, created_at: s.created_at, judged: s.judged, matched_pm_id: s.matched_pm_id })) : null,
      emergencies: full ? R.events.slice().sort((a, b) => a.seq - b.seq).map(e => ({ id: e.id, seq: e.seq, status: e.status, scheduled_at: e.scheduled_at,
        started_at: e.started_at, ends_at: e.ends_at, triggered_by: e.triggered_by,
        participants: R.eps.filter(x => x.event_id === e.id).map(x => ({ id: x.id, player_id: x.player_id, code: x.code, content: x.content,
          reward: x.reward, ends_at: x.ends_at, status: x.status, report: x.report })) })) : null,
    };
  }

  function view(R, p, t) {
    const me = byToken(R, p.token); const adm = isAdmin(R, p.admin);
    let roleName = 'guest';
    if (p.as === 'admin' && adm) roleName = 'admin'; else if (me) roleName = 'player'; else if (adm) roleName = 'admin';
    if (me) me.last_seen = t;
    const active = R.events.find(e => e.status === 'ACTIVE');
    return {
      ok: true, server_now: t,
      room: { code: R.code, name: R.name, status: R.status, created_at: R.created_at, started_at: R.started_at, ends_at: R.ends_at,
        ended_at: R.ended_at, settings: JSON.parse(JSON.stringify(R.settings)) },
      roster: R.players.slice().sort((a, b) => a.joined_at - b.joined_at).map(x => ({ id: x.id, nickname: x.nickname, avatar: x.avatar,
        ready: x.ready, is_admin: x.is_admin, agent_code: R.started_at ? x.agent_code : null, online: t - x.last_seen < 75000 })),
      notices: R.notices.slice(-30),
      emergency: active ? { id: active.id, seq: active.seq, started_at: active.started_at, ends_at: active.ends_at } : null,
      emergency_used: R.events.filter(e => e.status === 'ACTIVE' || e.status === 'CLOSED').length,
      emergency_total: R.settings.emergency_on ? R.settings.emergency_count : 0,
      role: roleName,
      me: roleName === 'player' ? meView(R, me) : null,
      admin: roleName === 'admin' ? adminView(R, t) : null,
      results: R.status === 'FINISHED' ? R.results : null,
    };
  }

  /* ======================= 진입점 ======================= */
  /**
   * 모든 요청의 단일 진입점 (SQL 의 s9_call 과 동일)
   * @param {{rooms:Object, debug?:boolean}} db  LocalStorage 에 저장되는 전체 상태
   * @param {Object} p  { op, room, token?, admin?, ... }
   */
  function call(db, p) {
    p = p || {}; db.rooms = db.rooms || {};
    const t = (db.debug && p.debug_now) ? Number(p.debug_now) : Date.now();
    const op = str(p.op);
    if (op === 'create_room') return createRoom(db, p, t);
    const R = db.rooms[str(p.room).trim().toUpperCase()];
    if (!R) fail('존재하지 않는 작전 코드입니다.');
    tick(R, t);
    switch (op) {
      case 'state': return view(R, p, t);
      case 'admin_login': return adminLogin(R, p);
      case 'join': return join(R, p, t);
      case 'recover': return recover(R, p, t);
      case 'photo': {
        const pm = R.pms.find(x => x.id === p.pm_id); if (!pm) fail('미션을 찾을 수 없습니다.');
        const me = byToken(R, p.token);
        const ok = (me && me.id === pm.player_id) || (isAdmin(R, p.admin) && !restricted(R)) || R.status === 'FINISHED';
        if (!ok) fail('열람 권한이 없습니다.');
        return { ok: true, photo: pm.photo || null };
      }
    }
    if (op.startsWith('admin_')) return adminOp(R, p, t, op);
    const me = needPlayer(R, p);
    switch (op) {
      case 'set_ready': needStatus(R, ['LOBBY'], '참가 모집 중에만 바꿀 수 있습니다.'); me.ready = !!p.ready; bump(R); return { ok: true };
      case 'seen_intro': me.intro_seen = true; return { ok: true };
      case 'open_mission': {
        needStatus(R, ['ACTIVE']); const pm = myPm(R, me, p.pm_id);
        if (pm.status === 'ASSIGNED') { pm.status = 'IN_PROGRESS'; pm.opened_at = t; plog(me, t, 'mission', `미션 #${pm.slot} 기밀문서 개봉`); bump(R); }
        return { ok: true };
      }
      case 'report_mission': return reportMission(R, me, p, t);
      case 'replace_mission': return replaceMission(R, me, p, t);
      case 'snipe': return snipe(R, me, p, t);
      case 'use_skill': return useSkill(R, me, p, t);
      case 'report_emergency': return reportEmergency(R, me, p, t);
      default: fail('알 수 없는 요청입니다.');
    }
  }

  G.S9Engine = { call, tick, compute, normSettings, S9Error, DEFAULTS, _hash: hash };
  G.S9Error = S9Error;
})(typeof window !== 'undefined' ? window : globalThis);
