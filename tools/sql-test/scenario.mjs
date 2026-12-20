// SECRET 9 — end-to-end SQL scenario test.
//
// Plays complete games through public.s9_call ONLY, connected as role `anon`
// (SET ROLE anon), exactly like PostgREST would. Time is driven with p.debug_now,
// which requires `s9.allow_debug_now = on` in the test database (bootstrap --debug-now).
// A separate superuser session is used only for white-box checks (T19 determinism,
// score_events) — never to drive the game.
//
//   node tools/sql-test/scenario.mjs <container>
import { readFileSync } from 'node:fs';
import { Psql, dq } from './lib.mjs';

const CONTAINER = process.argv[2] || 's9-sqltest';
const anon = new Psql(CONTAINER, 'anon');
const anon2 = new Psql(CONTAINER, 'anon');      // second connection for concurrency tests
const su = new Psql(CONTAINER, null);           // superuser: white-box checks only

const MISSIONS = JSON.parse(readFileSync(new URL('../../data/missions.json', import.meta.url), 'utf8'));
const MBY = Object.fromEntries(MISSIONS.map((m) => [m.code, m]));

// ------------------------------------------------------------------ helpers
let clock = Date.UTC(2027, 0, 15, 1, 0, 0);
const MIN = 60000;

async function rawCall(p, sess = anon) {
  const body = Object.assign({}, p, { debug_now: clock });
  clock += 7;
  const r = await sess.query(`select public.s9_call(${dq(JSON.stringify(body))}::jsonb)`);
  if (r.error) return { __error: r.error };
  const v = JSON.parse(r.rows[0]);
  if (v && v.ok === false) return { __error: v.message, __soft: true };   // recover failure (HTTP 400 via response.status)
  return v;
}
async function ok(p, sess = anon) {
  const r = await rawCall(p, sess);
  if (r.__error) throw new Error(`${p.op} unexpectedly failed: ${r.__error}`);
  return r;
}
async function err(p, sess = anon) { const r = await rawCall(p, sess); return r.__error || null; }
async function sql(q, sess = su) { const r = await sess.query(q); if (r.error) throw new Error(`${q}: ${r.error}`); return r.rows; }

const results = new Map();
function check(id, name, cond, info) {
  if (!results.has(id)) results.set(id, { name, pass: true, n: 0, fails: [] });
  const r = results.get(id); r.n++;
  if (!cond) { r.pass = false; r.fails.push(info === undefined ? `#${r.n}` : `#${r.n}: ${info}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const live = (me, slot) => me.missions.find((m) => m.slot === slot && m.status !== 'REPLACED');

// ------------------------------------------------------------------ main 9-player game (admin plays)
async function mainGame() {
  const C = await ok({ op: 'create_room', name: '메인 작전', admin_password: 'secret99',
    settings: { emergency_auto: false, emergency_count: 3 } });
  const room = C.room, admin = C.admin;
  check('T00', 'create_room: room code + 40-hex admin token', /^[A-HJ-NP-Z2-9]{6}$/.test(room) && /^[0-9a-f]{40}$/.test(admin), room);
  const call = (p, s) => ok(Object.assign({ room }, p), s);
  const fail = (p, s) => err(Object.assign({ room }, p), s);
  check('T00', 'unknown room', (await err({ op: 'state', room: 'ZZZZZZ' })) === '존재하지 않는 작전 코드입니다.');
  check('T00', 'room code is trimmed + upper-cased', (await ok({ op: 'state', room: ' ' + room.toLowerCase() + ' ' })).room.code === room);

  // T01 join
  const nicks = ['윤경', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];
  const P = [];
  for (let i = 0; i < 9; i++) {
    const j = await call({ op: 'join', nickname: nicks[i], avatar: 'a' + (i + 1), admin: i === 0 ? admin : undefined });
    P.push({ nick: nicks[i], token: j.token, id: j.player_id, rc: j.recovery_code });
  }
  check('T01', 'join ok + duplicate nickname rejected', P.every((p) => /^[0-9a-f]{40}$/.test(p.token) && /^\d{6}$/.test(p.rc)), 'token/recovery_code format');
  check('T01', 'join ok + duplicate nickname rejected', (await fail({ op: 'join', nickname: '  bRAVO ', avatar: 'a2' })) === '이미 사용 중인 닉네임입니다.');
  check('T01', 'join ok + duplicate nickname rejected', (await fail({ op: 'join', nickname: 'Juliet', avatar: 'a2' })) === '정원이 가득 찼습니다.');
  check('T01', 'join ok + duplicate nickname rejected', (await fail({ op: 'join', nickname: '', avatar: 'a2' })) === '닉네임은 1~12자로 입력하세요.');
  let g = await call({ op: 'state' });
  check('T01', 'join ok + duplicate nickname rejected', g.role === 'guest' && g.roster.length === 9 && g.roster[0].is_admin === true
    && g.roster.slice(1).every((r) => !r.is_admin) && g.roster.every((r) => r.agent_code === null), 'roster');

  check('T18', 'admin ops with a player token rejected', (await fail({ op: 'admin_lock', admin: P[1].token })) === '관리자 권한이 없습니다.');
  check('X01', 'lobby rules', (await fail({ op: 'admin_lock', admin })) === '모든 요원이 준비 완료해야 합니다.');
  for (const p of P) await call({ op: 'set_ready', token: p.token, ready: true });
  await call({ op: 'admin_lock', admin });
  check('X01', 'lobby rules', (await fail({ op: 'join', nickname: 'Late', avatar: 'a1' })) === '참가 모집이 마감되었습니다.');
  check('X01', 'lobby rules', (await fail({ op: 'set_ready', token: P[1].token, ready: false })) === '참가 모집 중에만 바꿀 수 있습니다.');
  check('T18', 'admin ops with a player token rejected', (await fail({ op: 'admin_start', admin: P[0].token })) === '관리자 권한이 없습니다.');
  await call({ op: 'admin_start', admin });

  // snapshot every player's own view
  const refresh = async (p) => { const s = await call({ op: 'state', token: p.token }); p.me = s.me; p.view = s; return s; };
  for (const p of P) await refresh(p);
  const started = P[0].view.room.started_at;
  for (const p of P) { p.job = p.me.job.key; p.code = p.me.agent_code; p.target = p.me.target && p.me.target.id; }

  // T02 targets
  const tmap = Object.fromEntries(P.map((p) => [p.id, p.target]));
  let cur = P[0].id; const seen = new Set();
  for (let k = 0; k < 9; k++) { seen.add(cur); cur = tmap[cur]; }
  check('T02', 'targets form one 9-cycle, no self-target', P.every((p) => p.target && p.target !== p.id), 'self/none');
  check('T02', 'targets form one 9-cycle, no self-target', cur === P[0].id && seen.size === 9, 'cycle');
  check('T02', 'targets form one 9-cycle, no self-target', new Set(Object.values(tmap)).size === 9, 'in-degree');
  check('T02', 'targets form one 9-cycle, no self-target', eq(P.map((p) => p.code).sort(), ['001', '002', '003', '004', '005', '006', '007', '008', '009']), 'agent codes 001..009');
  check('T02', 'targets form one 9-cycle, no self-target', new Set(P.map((p) => p.job)).size === 9, 'jobs: 9 distinct roles');

  // T03 / T04 missions
  const adminView = async () => (await call({ op: 'state', admin, token: P[0].token, as: 'admin' }));
  let av = await adminView();
  check('T03', '27 missions assigned', P.reduce((s, p) => s + p.me.missions.length, 0) === 27 && av.admin.stats.missions_total === 27);
  for (const p of P) {
    const d = p.me.missions.map((m) => m.difficulty).sort();
    const codes = p.me.missions.map((m) => m.code);
    check('T04', 'difficulty 1,2,3 once each, no duplicate codes per player', eq(d, [1, 2, 3]) && new Set(codes).size === 3
      && eq(p.me.missions.map((m) => m.slot), [1, 2, 3]) && p.me.missions.every((m) => m.status === 'ASSIGNED' && m.points === m.difficulty * 100), p.nick);
  }

  // T24 restricted admin
  check('T24', 'restricted admin (admin_plays) gets players/snipes/emergencies = null in ACTIVE',
    av.role === 'admin' && av.admin.full === false && av.admin.players === null && av.admin.snipes === null
    && av.admin.emergencies === null && av.me === null && av.admin.stats.players === 9, JSON.stringify(av.admin).slice(0, 200));
  check('T24', 'restricted admin ...', (await call({ op: 'state', admin, token: P[0].token })).role === 'player', 'token without as=admin → player');

  // T17 secrecy
  for (const p of P) {
    const text = JSON.stringify(p.view);
    const leaks = [];
    for (const q of P) {
      if (q === p) continue;
      for (const m of q.me.missions) if (text.includes(m.id)) leaks.push(`${q.nick} pm`);
      if (text.includes(`"${q.job}"`)) leaks.push(`${q.nick} job`);
    }
    if ((text.match(/"target":\{/g) || []).length !== 1) leaks.push('target count');
    if (/nullified|ghost_at|thief|prophecy_code|session_hash|recovery|password/.test(text)) leaks.push('secret field');
    check('T17', "player state never contains another player's missions/job/target", leaks.length === 0, `${p.nick}: ${leaks.join(',')}`);
  }
  for (const t of ['s9_player_missions', 's9_players', 's9_rooms', 's9_targets', 's9_snipes', 's9_skill_logs']) {
    const r = await anon.query(`select * from public.${t} limit 1`);
    check('T17', '... and direct table access as anon fails', r.error && r.error.includes('permission denied'), `${t}: ${r.error}`);
  }
  const rs = await anon.query(`select room_code, version, status from public.s9_signals where room_code = '${room}'`);
  check('T17', '... s9_signals is readable by anon', !rs.error && rs.rows.length === 1 && rs.rows[0].startsWith(room + '|'), rs.error || rs.rows[0]);
  const rf = await anon.query(`select public.s9_compute_results(gen_random_uuid(), now())`);
  check('T17', '... internal functions are not executable by anon', rf.error && rf.error.includes('permission denied'), rf.error);
  const ru = await anon.query(`update public.s9_signals set version = 0`);
  check('T17', '... s9_signals is not writable by anon', ru.error && ru.error.includes('permission denied'), ru.error);

  const J = Object.fromEntries(P.map((p) => [p.job, p]));
  const { ASSASSIN: As, DETECTIVE: De, THIEF: Th, SHIELD: Sh, PROPHET: Pr, DOUBLE: Do, HACKER: Ha, SNIPER: Sn, GHOST: Gh } = J;

  // ---- skills
  clock += MIN;
  check('X02', 'skill rules', (await fail({ op: 'use_skill', token: Sh.token, request_id: 'sh1' })) === '자동으로 발동되는 능력입니다.');
  const d1 = await call({ op: 'use_skill', token: Do.token, pm_id: live(Do.me, 1).id, request_id: 'do-1' });
  check('T12', 'DOUBLE doubles', d1.result === '미션 #1 점수 2배 적용 대기', d1.result);
  const d1r = await call({ op: 'use_skill', token: Do.token, pm_id: live(Do.me, 2).id, request_id: 'do-1' });
  check('T21', 'same request_id charges once (snipe + skill)', d1r.result === d1.result && d1r.duplicate === true, 'skill replay');
  check('T13', 'second skill use rejected', (await fail({ op: 'use_skill', token: Do.token, pm_id: live(Do.me, 2).id, request_id: 'do-2' })) === '이미 사용한 능력입니다.');
  await refresh(Do);
  check('T13', 'second skill use rejected', Do.me.job.uses_left === 0 && live(Do.me, 1).double === true && live(Do.me, 2).double === false, 'uses_left/double flags');
  check('T06', 'replace rules', (await fail({ op: 'replace_mission', token: Do.token, pm_id: live(Do.me, 1).id })) === '특수 능력이 적용된 미션은 교체할 수 없습니다.');

  check('X02', 'skill rules', (await fail({ op: 'use_skill', token: As.token, target: As.id, request_id: 'as0' })) === '자기 자신에게는 쓸 수 없습니다.');
  check('X02', 'skill rules', (await fail({ op: 'use_skill', token: As.token, request_id: 'as0' })) === '대상을 선택하세요.');
  const a1 = await call({ op: 'use_skill', token: As.token, target: De.id, request_id: 'as1' });
  check('X03', 'ASSASSIN → NULLIFIED', a1.result === `AGENT ${De.code}의 미션 하나에 암살 표식을 남겼습니다. 결과는 최종 공개 때 반영됩니다.`, a1.result);

  const g1 = await call({ op: 'use_skill', token: Gh.token, pm_id: live(Gh.me, 1).id, request_id: 'gh1' });
  check('X04', 'GHOST → BLOCKED_GHOST', g1.result === '미션 #1 유령 위장 완료', g1.result);
  const h1 = await call({ op: 'use_skill', token: Ha.token, request_id: 'ha1' });
  const s1 = await call({ op: 'use_skill', token: Sn.token, request_id: 'sn1' });
  check('X02', 'skill rules', h1.result === '미션 교체권 +1' && s1.result === '저격권 +1', `${h1.result} / ${s1.result}`);
  const t1 = await call({ op: 'use_skill', token: Th.token, target: Pr.id, request_id: 'th1' });
  check('X05', 'THIEF steal capped by target mission points', t1.result === `AGENT ${Pr.code}를 표적으로 지정했습니다. 결과는 최종 공개 때 반영됩니다.`, t1.result);
  const de1 = await call({ op: 'use_skill', token: De.token, target: Gh.id, request_id: 'de1' });
  const mk = de1.result.match(/^AGENT (\d{3})의 미션 키워드: 「(.+)」$/);
  check('X02', 'skill rules', mk && mk[1] === Gh.code && Gh.me.missions.some((m) => MBY[m.code].keyword === mk[2]), de1.result);
  const pr1 = await call({ op: 'use_skill', token: Pr.token, request_id: 'pr1' });
  await refresh(Pr);
  check('X06', 'PROPHET → next emergency', /^다음 돌발 미션: 「.+」 \(제한 \d+분, \+50\)$/.test(pr1.result) && Pr.me.prophecy !== null, pr1.result);
  const prophecyContent = Pr.me.prophecy && Pr.me.prophecy.content;

  // ---- T05 report
  clock += MIN;
  const doPm = live(Do.me, 1).id;
  await call({ op: 'open_mission', token: Do.token, pm_id: doPm });
  const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  check('T05', 'report stored', (await fail({ op: 'report_mission', token: Do.token, pm_id: doPm, content: '   ' })) === '수행 내용을(를) 1~500자로 입력하세요.');
  check('T05', 'report stored', (await fail({ op: 'report_mission', token: Do.token, pm_id: doPm, content: 'x', photo: 'http://evil/x.png' })) === '사진 형식이나 크기가 올바르지 않습니다.');
  check('T05', 'report stored', (await fail({ op: 'report_mission', token: Gh.token, pm_id: doPm, content: 'x' })) === '미션을 찾을 수 없습니다.');
  await call({ op: 'report_mission', token: Do.token, pm_id: doPm, content: '  더블 미션 완료\r\n증거 있음 ', performed_at: started - 10 * 3600000,
    related: [Sh.id, 'not-a-uuid', Do.id, Sh.id, Gh.id], witness: Gh.id, photo });
  await refresh(Do);
  const rep = live(Do.me, 1);
  check('T05', 'report stored', rep.status === 'SUBMITTED' && rep.report && rep.report.content === '더블 미션 완료\n증거 있음'
    && eq(rep.report.related, [Sh.id, Gh.id]) && rep.report.witness === Gh.id && rep.report.has_photo === true
    && rep.report.performed_at === started - 60000 && Do.me.score.pending === rep.points, JSON.stringify(rep.report));
  check('T05', 'report stored', (await fail({ op: 'report_mission', token: Do.token, pm_id: doPm, content: 'again' })) === '이미 보고했거나 수행할 수 없는 미션입니다.');
  check('T05', 'report stored', (await call({ op: 'photo', pm_id: doPm, token: Do.token })).photo === photo, 'own photo');
  check('T05', 'report stored', (await fail({ op: 'photo', pm_id: doPm, token: Gh.token })) === '열람 권한이 없습니다.', 'other player photo');
  check('T05', 'report stored', (await fail({ op: 'photo', pm_id: doPm, admin })) === '열람 권한이 없습니다.', 'restricted admin photo');

  // ---- T06 replace (HACKER has 2 swaps now)
  await refresh(Ha);
  const held0 = Ha.me.missions.map((m) => m.code);
  const old2 = live(Ha.me, 2);
  const r1 = await call({ op: 'replace_mission', token: Ha.token, pm_id: old2.id });
  await refresh(Ha);
  const oldRow = Ha.me.missions.find((m) => m.id === old2.id), new1 = live(Ha.me, 2);
  check('T06', 'replace → old REPLACED, new same difficulty, never a previously held code',
    oldRow.status === 'REPLACED' && oldRow.replaced_at !== null && new1.id === r1.pm_id && new1.status === 'ASSIGNED'
    && new1.difficulty === old2.difficulty && !held0.includes(new1.code), `${old2.code} → ${new1.code}`);
  const r2 = await call({ op: 'replace_mission', token: Ha.token, pm_id: new1.id });
  await refresh(Ha);
  const new2 = live(Ha.me, 2);
  check('T06', 'replace ...', new2.id === r2.pm_id && new2.difficulty === old2.difficulty && ![...held0, new1.code].includes(new2.code)
    && Ha.me.missions.length === 5 && Ha.me.swaps_left === 0, `${new1.code} → ${new2.code}`);
  check('T06', 'replace ...', (await fail({ op: 'replace_mission', token: Ha.token, pm_id: new2.id })) === '미션 교체권이 없습니다.');

  // ---- more reports for scoring
  for (const s of [1, 2, 3]) await call({ op: 'report_mission', token: De.token, pm_id: live(De.me, s).id, content: `De #${s}` });
  for (const s of [1, 2]) await call({ op: 'report_mission', token: Sh.token, pm_id: live(Sh.me, s).id, content: `Sh #${s}` });
  for (const s of [1, 2]) await call({ op: 'report_mission', token: Gh.token, pm_id: live(Gh.me, s).id, content: `Gh #${s}` });
  for (const s of [1, 3]) await call({ op: 'report_mission', token: Sn.token, pm_id: live(Sn.me, s).id, content: `Sn #${s}` });
  await call({ op: 'report_mission', token: Th.token, pm_id: live(Th.me, 1).id, content: 'Th #1' });

  // ---- snipes
  clock += MIN;
  const snipe = (p, target, rid, s) => call({ op: 'snipe', token: p.token, target: target.id, suspicious: '수상한 행동', guess: '추리한 미션', evidence: '', request_id: rid }, s);
  const S1 = await snipe(De, Sh, 'de-s1');
  await refresh(De);
  check('T07', 'snipe consumes exactly 1', De.me.snipes_left === 1 && De.me.snipes.length === 1 && De.me.snipes[0].id === S1.snipe_id, `left ${De.me.snipes_left}`);
  const S2 = await snipe(Pr, Sh, 'pr-s1');
  const S2b = await snipe(Pr, Sh, 'pr-s1');
  await refresh(Pr);
  check('T21', 'same request_id charges once (snipe + skill)', S2b.snipe_id === S2.snipe_id && S2b.duplicate === true && Pr.me.snipes_left === 1 && Pr.me.snipes.length === 1, `left ${Pr.me.snipes_left}`);
  check('X07', 'snipe rules', (await fail({ op: 'snipe', token: Pr.token, target: Pr.id, suspicious: 'a', guess: 'b', request_id: 'self' })) === '자기 자신은 저격할 수 없습니다.');
  check('X07', 'snipe rules', (await fail({ op: 'snipe', token: Pr.token, target: '00000000-0000-0000-0000-000000000000', suspicious: 'a', guess: 'b', request_id: 'nobody' })) === '저격 대상을 선택하세요.');
  check('X07', 'snipe rules', (await fail({ op: 'snipe', token: Pr.token, target: Sh.id, suspicious: '', guess: 'b', request_id: 'empty' })) === '의심 행동을(를) 1~300자로 입력하세요.');
  const S3 = await snipe(As, Gh, 'as-s1');
  const S4 = await snipe(Ha, Gh, 'ha-s1');
  const S5 = await snipe(Th, Sn, 'th-s1');
  const S6 = await snipe(Do, Sn, 'do-s1');
  const S7 = await snipe(Sn, As, 'sn-s1');
  const S8 = await snipe(Sn, As, 'sn-s2');
  const S9 = await snipe(Sn, As, 'sn-s3');
  check('T08', "3rd snipe rejected with '남은 저격권이 없습니다.'", (await fail({ op: 'snipe', token: Sn.token, target: As.id, suspicious: 'a', guess: 'b', request_id: 'sn-s4' })) === '남은 저격권이 없습니다.', 'SNIPER 4th');
  const S10 = await snipe(De, Th, 'de-s2');
  check('T08', "3rd snipe rejected ...", (await fail({ op: 'snipe', token: De.token, target: Th.id, suspicious: 'a', guess: 'b', request_id: 'de-s3' })) === '남은 저격권이 없습니다.', 'normal 3rd');
  const S11 = await snipe(Do, Ha, 'do-s2');

  // ---- emergency (manual)
  check('X08', 'judging is REVIEW-only for a restricted admin', (await fail({ op: 'admin_approve_all', admin })) === '지금은 판정할 수 없습니다.');
  clock += MIN;
  await call({ op: 'admin_emergency', admin });
  check('X09', 'emergency rules', (await fail({ op: 'admin_emergency', admin })) === '이미 돌발 미션이 진행 중입니다.');
  for (const p of P) await refresh(p);
  check('X09', 'emergency rules', P.every((p) => p.me.emergency && p.me.emergency.status === 'IN_PROGRESS' && p.me.emergency.seq === 1
    && p.me.emergency.ends_at > p.me.emergency.started_at), 'all 9 received #1');
  check('X06', 'PROPHET → next emergency', Pr.me.emergency.content === prophecyContent && Pr.me.prophecy === null, `${Pr.me.emergency.content} vs ${prophecyContent}`);
  check('X09', 'emergency rules', P[0].view.emergency && P[0].view.emergency.seq === 1 && P[0].view.emergency_total === 3 && P[0].view.emergency_used === 1
    && P[0].view.notices.some((n) => n.kind === 'emergency' && n.text === '긴급 지령 #1 발령'), 'public emergency block');
  for (const p of [De, Sh, Do]) await call({ op: 'report_emergency', token: p.token, ep_id: p.me.emergency.id, content: '돌발 완료' });
  clock = Ha.me.emergency.ends_at + 1;
  check('T14', 'emergency report after its ends_at rejected', (await fail({ op: 'report_emergency', token: Ha.token, ep_id: Ha.me.emergency.id, content: '늦음' })) === '제한 시간이 종료되었습니다.');
  await refresh(Ha);
  const haEp = Ha.me.emergency || Ha.me.emergency_history[0];
  check('T14', 'emergency report after its ends_at rejected', haEp && haEp.status === 'EXPIRED', haEp && haEp.status);
  clock += 15 * MIN;
  g = await call({ op: 'state' });
  check('X09', 'emergency rules', g.emergency === null && g.emergency_used === 1, 'event closed by tick');

  // ---- T15 recover + lockout
  check('T15', 'recover with recovery_code restores access', (await fail({ op: 'recover', nickname: 'nobody', recovery_code: '123456' })) === '닉네임 또는 인증 코드가 올바르지 않습니다.');
  const rec = await call({ op: 'recover', nickname: ` ${Th.nick.toUpperCase()} `, recovery_code: Th.rc });
  check('T15', 'recover ...', rec.player_id === Th.id && /^[0-9a-f]{40}$/.test(rec.token) && rec.token !== Th.token);
  check('T15', 'recover ...', (await call({ op: 'state', token: Th.token })).role === 'guest', 'old token → guest');
  check('T15', 'recover ...', (await fail({ op: 'open_mission', token: Th.token, pm_id: live(Th.me, 2).id })) === '인증 정보가 올바르지 않습니다.', 'old token rejected');
  Th.token = rec.token;
  check('T15', 'recover ...', (await call({ op: 'state', token: Th.token })).me.id === Th.id, 'new token works');
  const wrong = As.rc === '000000' ? '000001' : '000000';
  let soft = true;
  for (let k = 0; k < 5; k++) {
    const r = await rawCall({ op: 'recover', room, nickname: As.nick, recovery_code: wrong });
    soft = soft && r.__soft === true && r.__error === '닉네임 또는 인증 코드가 올바르지 않습니다.';
  }
  check('T15', 'recover: 5 failures → 10 min lock (counter persisted)', soft, 'wrong-code answers');
  check('T15', 'recover: lock', (await fail({ op: 'recover', nickname: As.nick, recovery_code: As.rc })) === '인증 시도가 너무 많습니다. 잠시 후 다시 시도하세요.');
  clock += 10 * MIN + 1000;
  const rec2 = await call({ op: 'recover', nickname: As.nick, recovery_code: As.rc });
  check('T15', 'recover: works after the lock', rec2.player_id === As.id);
  As.token = rec2.token;

  // ---- end → REVIEW
  await call({ op: 'admin_end', admin });
  check('X10', 'after game end', (await fail({ op: 'snipe', token: Ha.token, target: Gh.id, suspicious: 'a', guess: 'b', request_id: 'late' })) === '게임이 종료되어 저격할 수 없습니다.');
  av = await adminView();
  const avp = Object.fromEntries(av.admin.players.map((x) => [x.id, x]));
  check('X10', 'after game end', av.room.status === 'REVIEW' && av.admin.full === true && av.admin.players.length === 9 && av.admin.snipes.length === 11
    && av.admin.emergencies.length === 3 && av.admin.emergencies[1].status === 'CANCELLED', 'full admin view in REVIEW');
  const nullified = avp[De.id].missions.filter((m) => m.nullified);
  check('X03', 'ASSASSIN → NULLIFIED', nullified.length === 1, `nullified count ${nullified.length}`);
  check('X04', 'GHOST → BLOCKED_GHOST', avp[Gh.id].missions.find((m) => m.slot === 1).ghost_at !== null);
  check('X10', 'after game end', avp[Pr.id].missions.every((m) => m.status === 'EXPIRED'), 'unreported → EXPIRED');
  const pend = av.admin.stats.pending;
  const fin1 = await fail({ op: 'admin_finalize', admin });
  check('X11', 'finalize guard', fin1 === `판정이 끝나지 않았습니다 (미션 ${pend.missions} · 돌발 ${pend.emergencies} · 저격 ${pend.snipes})` && pend.snipes === 11 && pend.emergencies === 3, fin1);

  const ap = await call({ op: 'admin_approve_all', admin });
  check('X11', 'finalize guard', ap.approved_missions === pend.missions && ap.approved_emergencies === 3, JSON.stringify(ap));
  await call({ op: 'admin_judge_mission', admin, pm_id: live(Sn.me, 1).id, approve: false });

  const judge = (snipe_id, matched_pm_id) => call({ op: 'admin_judge_snipe', admin, snipe_id, matched_pm_id });
  const jfail = (snipe_id, matched_pm_id) => fail({ op: 'admin_judge_snipe', admin, snipe_id, matched_pm_id });
  check('X12', 'judge_snipe validation', (await jfail(S1.snipe_id, live(Pr.me, 1).id)) === '저격 대상의 미션이 아닙니다.');
  check('X12', 'judge_snipe validation', (await jfail(S11.snipe_id, old2.id)) === '저격 시점에 유효한 미션이 아닙니다.');
  await judge(S1.snipe_id, live(Sh.me, 1).id);
  await judge(S2.snipe_id, live(Sh.me, 2).id);
  await judge(S3.snipe_id, live(Gh.me, 1).id);
  await judge(S4.snipe_id, live(Gh.me, 1).id);
  await judge(S5.snipe_id, live(Sn.me, 3).id);
  await judge(S6.snipe_id, live(Sn.me, 3).id);
  await judge(S7.snipe_id, live(As.me, 1).id);
  check('X12', 'judge_snipe validation', (await jfail(S8.snipe_id, live(As.me, 1).id)) === '같은 미션에 대한 중복 저격입니다.');
  for (const s of [S7, S8, S9, S10, S11]) await judge(s.snipe_id, null);
  await call({ op: 'admin_finalize', admin });

  // ---- results
  const gs = await call({ op: 'state' });
  const R = gs.results;
  check('X13', 'FINISHED results visible to everyone', gs.room.status === 'FINISHED' && R && Array.isArray(R.ranking) && R.ranking.length === 9
    && (await refresh(Gh)).results !== null && gs.notices.some((n) => n.text === '최종 결과 공개'));
  const rk = Object.fromEntries(R.ranking.map((r) => [r.player_id, r]));
  const sn = Object.fromEntries(R.snipes.map((s) => [s.id, s]));
  const fm = (p, slot) => R.missions.find((m) => m.player_id === p.id && m.slot === slot && m.final !== 'REPLACED');

  check('T09', 'snipe HIT +200 and mission EXPOSED (0 pts)', sn[S5.snipe_id].result === 'HIT' && sn[S5.snipe_id].points === 200
    && fm(Sn, 3).final === 'EXPOSED' && fm(Sn, 3).points === 0 && fm(Sn, 3).exposed_by === Th.id
    && sn[S5.snipe_id].actual === fm(Sn, 3).content, JSON.stringify(sn[S5.snipe_id]));
  check('T10', 'MISS −100', [S7, S8, S9, S10, S11].every((s) => sn[s.snipe_id].result === 'MISS' && sn[s.snipe_id].points === -100 && sn[s.snipe_id].actual === null)
    && rk[Sn.id].breakdown.snipe === -300 && rk[Sn.id].snipe_misses === 3);
  check('T11', 'SHIELD blocks first valid snipe', sn[S1.snipe_id].result === 'BLOCKED_SHIELD' && sn[S1.snipe_id].points === 0
    && sn[S2.snipe_id].result === 'HIT' && fm(Sh, 1).final === 'SUCCESS' && fm(Sh, 2).final === 'EXPOSED'
    && (await refresh(Sh)).me.job.uses_left === 0
    && R.jobs.find((j) => j.player_id === Sh.id).uses.some((u) => u.text === `방패 발동 — AGENT ${De.code}의 저격 방어`));
  const doSlot1 = fm(Do, 1);
  check('T12', 'DOUBLE doubles', doSlot1.final === 'SUCCESS' && doSlot1.double === true && rk[Do.id].breakdown.double === doSlot1.points
    && rk[Do.id].breakdown.mission === doSlot1.points && rk[Do.id].skill_net === doSlot1.points, JSON.stringify(rk[Do.id].breakdown));
  check('X04', 'GHOST → BLOCKED_GHOST', sn[S3.snipe_id].result === 'BLOCKED_GHOST' && sn[S4.snipe_id].result === 'HIT'
    && fm(Gh, 1).final === 'EXPOSED' && fm(Gh, 1).exposed_by === Ha.id && fm(Gh, 2).final === 'SUCCESS'
    && R.jobs.find((j) => j.player_id === Gh.id).uses.some((u) => u.text === `유령 위장 발동 — AGENT ${As.code}의 저격 무효`));
  check('X14', 'DUPLICATE for second sniper on same mission', sn[S6.snipe_id].result === 'DUPLICATE' && sn[S6.snipe_id].points === 0 && rk[Do.id].breakdown.snipe === -100);
  const deFinals = R.missions.filter((m) => m.player_id === De.id).map((m) => m.final).sort();
  const nm = R.missions.find((m) => m.player_id === De.id && m.final === 'NULLIFIED');
  check('X03', 'ASSASSIN → NULLIFIED', eq(deFinals, ['NULLIFIED', 'SUCCESS', 'SUCCESS']) && nm.points === 0 && nm.code === nullified[0].code
    && rk[De.id].breakdown.mission === 600 - nm.difficulty * 100
    && R.jobs.find((j) => j.player_id === As.id).uses.some((u) => u.text === `암살 성공 — AGENT ${De.code}의 미션 「${nm.content}」 무효화`), deFinals.join(','));
  check('X05', 'THIEF steal capped by target mission points', rk[Pr.id].breakdown.mission === 0 && rk[Pr.id].breakdown.snipe === 200
    && rk[Th.id].breakdown.thief === 0 && rk[Pr.id].breakdown.thief === 0
    && R.jobs.find((j) => j.player_id === Th.id).uses.some((u) => u.text === `AGENT ${Pr.code}에게서 0점 강탈`), JSON.stringify(rk[Th.id].breakdown));
  check('X15', 'Sn slot1 REJECTED, replaced rows REPLACED', fm(Sn, 1).final === 'REJECTED'
    && R.missions.filter((m) => m.player_id === Ha.id && m.final === 'REPLACED').length === 2
    && R.missions.filter((m) => m.player_id === Ha.id).length === 5);
  // ties
  const tieOk = rk[Pr.id].total === 200 && rk[Ha.id].total === 200 && rk[Pr.id].rank === rk[Ha.id].rank
    && R.ranking.filter((r) => r.rank === rk[Pr.id].rank).length === 2
    && (R.ranking.find((r) => r.rank > rk[Pr.id].rank) || { rank: rk[Pr.id].rank + 2 }).rank === rk[Pr.id].rank + 2;
  check('X16', 'ties get equal rank (1,1,3 style)', tieOk, R.ranking.map((r) => `${r.rank}:${r.total}`).join(' '));
  const sorted = R.ranking.every((r, i, a) => i === 0 || a[i - 1].rank < r.rank || (a[i - 1].rank === r.rank && a[i - 1].agent_code < r.agent_code));
  check('X16', 'ranking order rank ASC, agent_code ASC', sorted && R.ranking[0].rank === 1);
  check('X16', 'total = sum of breakdown', R.ranking.every((r) => r.total === r.breakdown.mission + r.breakdown.double + r.breakdown.emergency + r.breakdown.snipe + r.breakdown.thief));
  const AW = Object.fromEntries(R.awards.map((a) => [a.key, a]));
  check('X17', 'awards present', eq(R.awards.map((a) => a.key), ['LEGEND', 'SHARPSHOOTER', 'WRONG_TREE', 'INVISIBLE', 'PUBLIC_ENEMY', 'FIRST_RESPONDER', 'PERFECTIONIST', 'PLOT_TWIST']),
    R.awards.map((a) => a.key).join(','));
  check('X17', 'awards: winners', eq(AW.WRONG_TREE.player_ids, [Sn.id]) && eq(AW.PUBLIC_ENEMY.player_ids, [As.id]) && AW.PUBLIC_ENEMY.desc === '저격당한 횟수 3회'
    && eq(AW.PERFECTIONIST.player_ids, [De.id]) && eq(AW.PLOT_TWIST.player_ids, [Do.id])
    && eq([...AW.FIRST_RESPONDER.player_ids].sort(), [De.id, Sh.id, Do.id].sort())
    && eq([...AW.SHARPSHOOTER.player_ids].sort(), [Pr.id, Ha.id, Th.id].sort())
    && eq(AW.LEGEND.player_ids, R.ranking.filter((r) => r.rank === 1).map((r) => r.player_id))
    && AW.INVISIBLE.player_ids.every((id) => rk[id].times_sniped === 0) && AW.INVISIBLE.player_ids.includes(Pr.id), JSON.stringify(R.awards).slice(0, 300));
  check('X18', 'results shape', eq(R.chain.length, 9) && R.chain.every((id, i) => tmap[id] === R.chain[(i + 1) % 9])
    && R.emergencies.length === 9 && R.emergencies.filter((e) => e.status === 'APPROVED').length === 3 && R.jobs.length === 9
    && typeof R.computed_at === 'number', 'chain/emergencies/jobs');

  // ---- T19 determinism + score_events (white-box, superuser)
  // recompute 5× (separate statements) and compare whole output + against the stored results
  const q1 = await sql(`select s9_compute_results(id, finished_at)::text from s9_rooms where room_code = '${room}'`);
  const qs = [];
  for (let k = 0; k < 4; k++) qs.push((await sql(`select s9_compute_results(id, finished_at)::text from s9_rooms where room_code = '${room}'`))[0]);
  const q3 = await sql(`select (s9_compute_results(id, finished_at) -> 'results') = results from s9_rooms where room_code = '${room}'`);
  // in-database comparison (independent of the client transport): 10 evaluations, 1 distinct value
  const q4 = await sql(`select count(distinct s9_compute_results(r.id, r.finished_at + g * interval '0 ms')::text)
                          from s9_rooms r cross join generate_series(1, 10) g where r.room_code = '${room}'`);
  check('T19', 'score computation twice → identical results', q4[0] === '1', `distinct in-db results: ${q4[0]}`);
  const diffKeys = [];
  for (const q of qs) {
    if (q === q1[0]) continue;
    const a = JSON.parse(q1[0]), b = JSON.parse(q);
    for (const k of Object.keys(a)) if (!eq(a[k], b[k])) diffKeys.push(k);
    for (const k of Object.keys(a.results)) if (!eq(a.results[k], b.results[k])) diffKeys.push('results.' + k);
  }
  check('T19', 'score computation twice → identical results', qs.every((q) => q === q1[0]) && q3[0] === 't', `differs: ${diffKeys.join(',')} stored=${q3[0]}`);
  const se = await sql(`select e.player_id, sum(e.points) from s9_score_events e join s9_rooms r on r.id = e.room_id where r.room_code = '${room}' group by 1`);
  const seMap = Object.fromEntries(se.map((l) => l.split('|')).map(([k, v]) => [k, Number(v)]));
  check('X19', 'score_events sum = total; unique (room, player, type, ref)', R.ranking.every((r) => (seMap[r.player_id] || 0) === r.total), JSON.stringify(seMap));
  const dupIns = await su.query(`insert into s9_score_events (room_id, player_id, event_type, ref_id, points, created_at)
    select room_id, player_id, event_type, ref_id, points, now() from s9_score_events e
     where room_id = (select id from s9_rooms where room_code = '${room}') limit 1`);
  check('X19', 'score_events ...', dupIns.error && dupIns.error.includes('duplicate key'), dupIns.error);

  // ---- reset
  check('X20', 'admin_reset', (await fail({ op: 'admin_reset', admin, password: 'nope' })) === '관리자 인증에 실패했습니다.');
  await call({ op: 'admin_reset', admin, password: 'secret99' });
  const after = await refresh(P[3]);
  check('X20', 'admin_reset', after.room.status === 'LOBBY' && after.roster.length === 9 && after.roster.every((r) => !r.ready && r.agent_code === null)
    && after.me.missions.length === 0 && after.me.job === null && after.me.target === null && after.results === null
    && after.notices.length === 1 && after.notices[0].text === '작전 초기화');
  const lg = await call({ op: 'admin_login', password: 'secret99' });
  check('X20', 'admin_login rotates token', /^[0-9a-f]{40}$/.test(lg.admin) && (await fail({ op: 'admin_unlock', admin })) === '관리자 권한이 없습니다.'
    && (await fail({ op: 'admin_login', password: 'bad' })) === '관리자 인증에 실패했습니다.');
}

// ------------------------------------------------------------------ room B: full admin, auto emergency, thief 100, concurrency
async function roomB() {
  const C = await ok({ op: 'create_room', name: 'B 작전', admin_password: 'bbbb', settings: { admin_plays: false, duration_min: 60, emergency_count: 2, emergency_auto: true } });
  const room = C.room, admin = C.admin;
  const call = (p, s) => ok(Object.assign({ room }, p), s);
  const fail = (p, s) => err(Object.assign({ room }, p), s);
  const P = [];
  check('X21', 'admin_plays=false: admin cannot join', (await fail({ op: 'join', nickname: 'Boss', avatar: 'a1', admin })) === '관리자 참가가 꺼져 있습니다.');
  for (let i = 0; i < 9; i++) {
    const j = await call({ op: 'join', nickname: 'B' + i, avatar: 'a' + (i + 1) });
    P.push({ id: j.player_id, token: j.token });
  }
  for (const p of P) await call({ op: 'set_ready', token: p.token, ready: true });
  await call({ op: 'admin_lock', admin });
  await call({ op: 'admin_start', admin });
  const av = (await call({ op: 'state', admin })).admin;
  const st = (await call({ op: 'state' })).room;
  const span = st.ends_at - st.started_at;
  check('X21', 'full admin view in ACTIVE', av.full === true && av.players.length === 9 && av.players.every((x) => x.missions.length === 3 && x.job)
    && av.emergencies.length === 2 && av.emergencies.every((e) => e.status === 'SCHEDULED'
      && e.scheduled_at >= st.started_at + 0.15 * span && e.scheduled_at <= st.started_at + 0.85 * span)
    && av.emergencies[0].scheduled_at <= av.emergencies[1].scheduled_at && span === 60 * MIN, JSON.stringify(av.emergencies));
  const byJob = Object.fromEntries(av.players.map((x) => [x.job.key, x]));
  const tok = Object.fromEntries(P.map((p) => [p.id, p.token]));
  const thief = byJob.THIEF;
  const victim = av.players.find((x) => x.id !== thief.id && x.job.key !== 'ASSASSIN');
  await call({ op: 'use_skill', token: tok[thief.id], target: victim.id, request_id: 'steal' });
  const hard = victim.missions.find((m) => m.difficulty === 3);
  await call({ op: 'report_mission', token: tok[victim.id], pm_id: hard.id, content: '어려운 미션 성공' });
  await call({ op: 'admin_judge_mission', admin, pm_id: hard.id, approve: true });
  const vme = (await call({ op: 'state', token: tok[victim.id] })).me;
  check('X21', 'full admin may judge during ACTIVE', vme.score.approved === 300 && vme.missions.find((m) => m.id === hard.id).status === 'APPROVED');
  check('X21', 'full admin may view photos/export during ACTIVE', (await call({ op: 'photo', admin, pm_id: hard.id })).photo === null
    && (await call({ op: 'admin_export', admin })).data.players.length === 9);

  // concurrency: two connections race on the same player
  const racer = av.players.find((x) => ![thief.id, victim.id].includes(x.id) && x.job.key !== 'SNIPER');
  const tgt = av.players.find((x) => x.id !== racer.id);
  const sp = (rid, sess) => rawCall({ op: 'snipe', room, token: tok[racer.id], target: tgt.id, suspicious: 'x', guess: 'y', request_id: rid }, sess);
  const [c1, c2] = await Promise.all([sp('same-rid', anon), sp('same-rid', anon2)]);
  let rme = (await call({ op: 'state', token: tok[racer.id] })).me;
  check('T21', 'same request_id charges once (concurrent)', !c1.__error && !c2.__error && c1.snipe_id === c2.snipe_id && rme.snipes_left === 1 && rme.snipes.length === 1,
    JSON.stringify([c1, c2]));
  const [c3, c4] = await Promise.all([sp('rid-a', anon), sp('rid-b', anon2)]);
  rme = (await call({ op: 'state', token: tok[racer.id] })).me;
  const errs = [c3, c4].filter((c) => c.__error).map((c) => c.__error);
  check('T07', 'snipe consumes exactly 1 (concurrent requests, 1 left)', errs.length === 1 && errs[0] === '남은 저격권이 없습니다.' && rme.snipes_left === 0 && rme.snipes.length === 2,
    JSON.stringify([c3, c4]));

  // signals
  const v1 = Number((await anon.query(`select version from s9_signals where room_code = '${room}'`)).rows[0]);
  await call({ op: 'open_mission', token: tok[racer.id], pm_id: av.players.find((x) => x.id === racer.id).missions[0].id });
  const v2 = Number((await anon.query(`select version from s9_signals where room_code = '${room}'`)).rows[0]);
  await call({ op: 'state', token: tok[racer.id] });
  const v3 = Number((await anon.query(`select version from s9_signals where room_code = '${room}'`)).rows[0]);
  check('X22', 'signals: mutating op bumps version, plain state does not', v2 === v1 + 1 && v3 === v2, `${v1} ${v2} ${v3}`);

  // auto emergency + warnings + auto end
  clock = av.emergencies[0].scheduled_at + 1;
  let g = await call({ op: 'state' });
  const ev = (await call({ op: 'state', admin })).admin.emergencies[0];
  check('X23', 'auto emergency fires on tick', g.emergency && g.emergency.seq === 1 && ev.status === 'ACTIVE' && ev.triggered_by === 'auto'
    && ev.participants.length === 9 && g.notices.some((n) => n.text === '긴급 지령 #1 발령'));
  check('X24', 'extend rules', (await fail({ op: 'admin_extend', admin, minutes: 0 })) === '연장할 시간을 입력하세요.'
    && (await fail({ op: 'admin_extend', admin, minutes: -120 })) === '종료 시각이 너무 이릅니다.');
  await call({ op: 'admin_extend', admin, minutes: 5 });
  const ends = (await call({ op: 'state' })).room.ends_at;
  check('X24', 'extend rules', ends === st.ends_at + 5 * MIN);
  clock = ends - 29 * MIN;
  await call({ op: 'state' });
  clock = ends - 9 * MIN;
  await call({ op: 'state' });
  g = await call({ op: 'state' });
  const warn = (t) => g.notices.filter((n) => n.kind === 'warning' && n.text === t).length;
  check('X25', 'end warnings once each', warn('작전 종료 30분 전') === 1 && warn('작전 종료 10분 전') === 1, JSON.stringify(g.notices.map((n) => n.text)));
  clock = ends;
  g = await call({ op: 'state' });
  check('X26', 'tick ends the game at ends_at', g.room.status === 'REVIEW' && g.room.ended_at === ends && g.notices.some((n) => n.text === '작전 종료 — 판정 단계'));

  await call({ op: 'admin_approve_all', admin });
  for (const s of (await call({ op: 'state', admin })).admin.snipes) await call({ op: 'admin_judge_snipe', admin, snipe_id: s.id, matched_pm_id: null });
  await call({ op: 'admin_finalize', admin });
  const R = (await call({ op: 'state' })).results;
  const rk = Object.fromEntries(R.ranking.map((r) => [r.player_id, r]));
  check('X05', 'THIEF steal capped by target mission points', rk[thief.id].breakdown.thief === 100 && rk[victim.id].breakdown.thief === -100
    && rk[victim.id].breakdown.mission === 300, `${rk[thief.id].breakdown.thief} / ${rk[victim.id].breakdown.thief}`);
  const exp = await call({ op: 'admin_export', admin });
  const et = JSON.stringify(exp);
  check('X27', 'admin_export excludes tokens/hashes/photos', exp.data && exp.data.pms.length === 27 && !/session_hash|recovery_hash|password|photo_data|admin_token|"\$2[aby]\$/.test(et));
}

// ------------------------------------------------------------------ room C: 4 players (T26)
async function roomC() {
  const C = await ok({ op: 'create_room', name: '소규모', admin_password: 'cccc', settings: { admin_plays: false, mission_count: 6, max_players: 5 } });
  const room = C.room, admin = C.admin;
  const call = (p) => ok(Object.assign({ room }, p));
  const fail = (p) => err(Object.assign({ room }, p));
  const P = [];
  for (let i = 0; i < 4; i++) P.push(await call({ op: 'join', nickname: 'C' + i, avatar: 'a3' }));
  for (const p of P) await call({ op: 'set_ready', token: p.token, ready: true });
  await call({ op: 'admin_lock', admin });
  await call({ op: 'admin_kick', admin, player_id: P[3].player_id });
  check('X28', 'kick in READY below 4 → LOBBY', (await call({ op: 'state' })).room.status === 'LOBBY');
  check('X28', 'lock needs 4', (await fail({ op: 'admin_lock', admin })) === '최소 4명이 필요합니다.');
  P[3] = await call({ op: 'join', nickname: 'C3b', avatar: 'a4' });
  await call({ op: 'set_ready', token: P[3].token, ready: true });
  const extra = await call({ op: 'join', nickname: 'C4', avatar: 'a5' });
  check('X28', 'settings: max_players below current count rejected', (await fail({ op: 'admin_settings', admin, settings: { max_players: 4 } })) === '현재 인원보다 적게 설정할 수 없습니다.');
  await call({ op: 'admin_settings', admin, settings: { max_players: 99, snipes: 'x', ctx: { song: false } } });
  const cs = (await call({ op: 'state' })).room.settings;
  check('X28', 'settings are clamped like engine.js', cs.max_players === 20 && cs.snipes === 2 && cs.ctx.song === false && cs.ctx.food === true && cs.admin_plays === false, JSON.stringify(cs));
  await call({ op: 'admin_settings', admin, settings: { max_players: 5, ctx: { song: true } } });
  await call({ op: 'admin_kick', admin, player_id: extra.player_id });
  // custom mission upsert / delete
  await call({ op: 'admin_mission_upsert', admin, mission: { difficulty: 2, content: '커스텀 미션 테스트', tags: ['touch', 'bogus'], keyword: '커스텀', min_people: 1 } });
  let pool = (await call({ op: 'state', admin })).admin.missions_pool;
  const c01 = pool.find((m) => m.code === 'C01');
  check('X29', 'mission pool editing', pool.length === 61 && c01 && c01.points === 200 && c01.category === 'custom' && c01.consent === true && eq(c01.tags, ['touch']));
  await call({ op: 'admin_mission_delete', admin, id: c01.id });
  pool = (await call({ op: 'state', admin })).admin.missions_pool;
  check('X29', 'mission pool editing', pool.length === 60 && !pool.some((m) => m.code === 'C01'));

  const bad = new Set(MISSIONS.filter((m) => m.min_people > 3).map((m) => m.code));
  let seenBad = [], total = 0, okDiff = true;
  for (let round = 0; round < 4; round++) {
    await call({ op: 'admin_lock', admin });
    await call({ op: 'admin_start', admin });
    const av = (await call({ op: 'state', admin })).admin;
    for (const x of av.players) {
      total += x.missions.length;
      for (const m of x.missions) if (bad.has(m.code)) seenBad.push(m.code);
      if (!eq(x.missions.map((m) => m.difficulty).sort(), [1, 1, 2, 2, 3, 3]) || new Set(x.missions.map((m) => m.code)).size !== 6) okDiff = false;
    }
    await call({ op: 'admin_reset', admin, password: 'cccc' });
    for (const p of P) await call({ op: 'set_ready', token: p.token, ready: true });
  }
  check('T26', 'min_people > n-1 never assigned (4 players)', seenBad.length === 0 && total === 96, `bad=${seenBad.join(',')} total=${total}`);
  check('T26', 'mission_count 6 → [1,2,3,1,2,3], no duplicates', okDiff);
}

// ------------------------------------------------------------------ run
const order = [];
try {
  await mainGame();
  await roomB();
  await roomC();
} catch (e) {
  check('RUN', 'scenario ran to completion', false, e.stack || String(e));
}
anon.close(); anon2.close(); su.close();

const NAMES = {
  T00: 'create_room / room lookup', T01: 'join ok + duplicate nickname rejected', T02: 'targets: one n-cycle, no self-target, codes, jobs',
  T03: '27 missions assigned', T04: 'difficulty 1,2,3 once each, no duplicate codes per player', T05: 'report stored (+photo access rules)',
  T06: 'replace → REPLACED, same difficulty, never a previously held code', T07: 'snipe consumes exactly 1', T08: "3rd snipe rejected '남은 저격권이 없습니다.'",
  T09: 'snipe HIT +200 and mission EXPOSED (0 pts)', T10: 'MISS −100', T11: 'SHIELD blocks first valid snipe', T12: 'DOUBLE doubles',
  T13: 'second skill use rejected', T14: 'emergency report after ends_at rejected', T15: 'recover restores access; 5 failures lock (persisted)',
  T17: 'player state has no foreign secrets; anon table access denied', T18: 'admin ops with a player token rejected',
  T19: 'score computation twice → identical results', T21: 'same request_id charges once (incl. concurrent)', T24: 'restricted admin gets players=null in ACTIVE',
  T26: 'min_people > n-1 never assigned (4 players)', X01: 'lobby rules (ready/lock/closed join)', X02: 'skill rules (auto/self/target/detective/hacker/sniper)',
  X03: 'ASSASSIN → NULLIFIED', X04: 'GHOST → BLOCKED_GHOST then HIT', X05: 'THIEF steal capped by target mission points (0 and 100)',
  X06: 'PROPHET prophecy used in next emergency', X07: 'snipe input rules', X08: 'restricted admin cannot judge in ACTIVE',
  X09: 'manual emergency rules', X10: 'game end → REVIEW, full admin view', X11: 'finalize guard message / approve_all',
  X12: 'judge_snipe validation', X13: 'FINISHED results for every role', X14: 'DUPLICATE for second sniper on same mission',
  X15: 'REJECTED / REPLACED finals', X16: 'ties share rank (1,1,3) + ordering', X17: 'awards present + winners', X18: 'results chain/emergencies/jobs',
  X19: 'score_events = totals, unique key enforced', X20: 'admin_reset / admin_login', X21: 'full admin (admin_plays=false) rights',
  X22: 'signals version bump', X23: 'auto emergency via tick', X24: 'admin_extend rules', X25: 'end warnings once each', X26: 'tick ends game at ends_at',
  X27: 'admin_export excludes secrets', X28: 'kick/lock/settings guards', X29: 'mission pool upsert/delete', RUN: 'scenario ran to completion',
};
const ids = [...results.keys()].sort();
let failed = 0;
console.log('\n ID   | RESULT | CHECKS | TEST');
console.log('------+--------+--------+' + '-'.repeat(70));
for (const id of ids) {
  const r = results.get(id);
  if (!r.pass) failed++;
  console.log(` ${id.padEnd(4)} | ${r.pass ? 'PASS  ' : 'FAIL  '} | ${String(r.n).padStart(6)} | ${NAMES[id] || r.name}`);
  if (!r.pass) for (const f of r.fails) console.log(`      |        |        |   ↳ ${String(f).split('\n').slice(0, 6).join('\n      |        |        |     ')}`);
}
console.log(`\n${ids.length - failed}/${ids.length} test groups passed` + (failed ? ` — ${failed} FAILED` : ''));
process.exit(failed ? 1 : 0);
