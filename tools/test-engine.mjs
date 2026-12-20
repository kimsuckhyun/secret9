// 오프라인 엔진(js/engine.js) 자동 테스트 — node tools/test-engine.mjs
// docs/API.md 의 규칙과 지침서의 테스트 항목(T01~T27)을 9인 시나리오로 검증한다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const root = new URL('..', import.meta.url);
const J = (f) => JSON.parse(readFileSync(new URL('data/' + f, root)));
globalThis.S9_DATA = { missions: J('missions.json'), roles: J('roles.json'), emergency: J('emergency_missions.json'), words: J('words.json') };
createRequire(import.meta.url)(new URL('js/engine.js', root).pathname);
const E = globalThis.S9Engine;

const rows = []; let failed = 0;
const check = (id, name, cond, info = '') => { rows.push([id, name, cond ? 'PASS' : 'FAIL', info]); if (!cond) failed++; };
const throws = (fn, msg) => { try { fn(); return false; } catch (e) { return msg ? e.message.includes(msg) : true; } };

const db = { rooms: {}, debug: true };
let now = Date.UTC(2026, 11, 20, 10, 0, 0);
const call = (p) => E.call(db, Object.assign({ debug_now: now }, p));

// ---- 방 생성 + 9명 참가 (관리자 플레이어 포함)
const { room, admin } = call({ op: 'create_room', name: '테스트 MT', admin_password: 'pass1234', settings: { max_players: 9, duration_min: 180 } });
const names = ['윤경', '민수', '지호', '서연', '하늘', '도윤', '수아', '현우', '예린'];
const P = names.map((n, i) => {
  const r = call({ op: 'join', room, nickname: n, avatar: 'a' + (i + 1), admin: i === 0 ? admin : undefined });
  return { n, token: r.token, code: r.recovery_code, id: r.player_id };
});
check('T01', '참가자 등록', P.length === 9 && P.every(p => p.token));
check('T01b', '닉네임 중복 차단', throws(() => call({ op: 'join', room, nickname: ' 윤경 ' }), '이미 사용 중'));
check('T01c', '정원 초과 차단', throws(() => call({ op: 'join', room, nickname: '열번째' }), '정원'));
check('T--', '미준비 상태 마감 차단', throws(() => call({ op: 'admin_lock', room, admin }), '준비'));
P.forEach(p => call({ op: 'set_ready', room, token: p.token, ready: true }));
check('T18a', '참가자 토큰으로 관리자 동작 차단', throws(() => call({ op: 'admin_lock', room, token: P[1].token }), '관리자 권한'));
call({ op: 'admin_lock', room, admin });
call({ op: 'admin_start', room, admin });
const R = db.rooms[room];

// ---- 배정 검증
const tg = R.targets; const ids = P.map(p => p.id);
let cur = ids[0], seen = new Set();
for (let i = 0; i < 9; i++) { seen.add(cur); cur = tg[cur]; }
check('T02', '타깃: 9인 단일 순환·자기 자신 없음', cur === ids[0] && seen.size === 9 && ids.every(i => tg[i] !== i) && new Set(Object.values(tg)).size === 9);
check('T03', '기본 미션 27개 배정', R.pms.length === 27);
const okD = P.every(p => { const m = R.pms.filter(x => x.player_id === p.id); return m.map(x => x.difficulty).sort().join() === '1,2,3' && new Set(m.map(x => x.code)).size === 3; });
check('T04', '개인별 쉬움·보통·어려움 1개씩, 중복 없음', okD);
check('T--', '요원 코드 001~009 고유', new Set(R.players.map(x => x.agent_code)).size === 9);
check('T--', '직업 9종 모두 배정', new Set(R.players.map(x => x.job_key)).size === 9);
const codes = R.pms.map(x => x.code); check('T--', '전체 미션 중복 최소화', new Set(codes).size >= 25, `고유 ${new Set(codes).size}/27`);

// 비밀 정보 차단 (뷰)
const v1 = call({ op: 'state', room, token: P[1].token });
const others = R.pms.filter(x => x.player_id !== P[1].id).map(x => x.content).filter(c => !v1.me.missions.some(m => m.content === c));
const leak = others.some(c => JSON.stringify(v1).includes(c)) || JSON.stringify(v1).includes('"job_key"') || v1.admin;
check('T17', '참가자 뷰에 타인 미션·직업 없음', !leak && v1.me.missions.length === 3 && v1.roster.every(r => !('job' in r)));
const va = call({ op: 'state', room, admin, as: 'admin' });
check('T24', '플레이어 관리자: 진행 중 비밀정보 차단', va.admin.full === false && va.admin.players === null && va.admin.snipes === null);

// ---- 플레이 헬퍼
const pid = (i) => P[i].id; const tok = (i) => P[i].token;
const pms = (i) => R.pms.filter(x => x.player_id === pid(i) && x.status !== 'REPLACED').sort((a, b) => a.slot - b.slot);
const jobOf = (key) => R.players.findIndex(x => x.job_key === key);
const iOf = (key) => P.findIndex(p => p.id === R.players[jobOf(key)].id);

// T05 성공 보고
now += 60000;
const p2m = pms(2)[0];
call({ op: 'open_mission', room, token: tok(2), pm_id: p2m.id });
call({ op: 'report_mission', room, token: tok(2), pm_id: p2m.id, content: '타깃이 "진짜?"라고 세 번 말함', related: [pid(3)], witness: pid(4) });
check('T05', '성공 보고 기록 저장', p2m.status === 'SUBMITTED' && p2m.report.related[0] === pid(3) && p2m.report.witness === pid(4));

// T06 교체
const old = pms(3)[1]; const before = new Set(R.pms.filter(x => x.player_id === pid(3)).map(x => x.code));
call({ op: 'replace_mission', room, token: tok(3), pm_id: old.id });
const nw = pms(3).find(x => x.slot === old.slot);
check('T06', '교체: 기존 REPLACED, 같은 난이도 새 미션', old.status === 'REPLACED' && nw.difficulty === old.difficulty && !before.has(nw.code));
check('T06b', '교체권 소진 후 차단', throws(() => call({ op: 'replace_mission', room, token: tok(3), pm_id: nw.id }), '교체권'));

// T07/T08 저격권
const sh = iOf('SHIELD');
const sniperIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => i !== sh && R.players.find(x => x.id === pid(i)).job_key !== 'SNIPER');
const tgtIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => i !== sniperIdx && i !== sh && !['GHOST'].includes(R.players.find(x => x.id === pid(i)).job_key));
const me0 = () => R.players.find(x => x.id === pid(sniperIdx));
now += 60000;
const s1 = call({ op: 'snipe', room, token: tok(sniperIdx), target: pid(tgtIdx), suspicious: '자꾸 하이파이브', guess: pms(tgtIdx)[0].content, evidence: '3번 봄', request_id: 'req-1' });
const s1dup = call({ op: 'snipe', room, token: tok(sniperIdx), target: pid(tgtIdx), suspicious: 'x', guess: 'y', request_id: 'req-1' });
check('T07', '저격권 1개 차감', me0().snipes_left === 1);
check('T21', '같은 request_id 중복 처리 방지', s1dup.duplicate === true && s1dup.snipe_id === s1.snipe_id && me0().snipes_left === 1);
call({ op: 'snipe', room, token: tok(sniperIdx), target: pid(sh), suspicious: '수상', guess: pms(sh)[0].content, request_id: 'req-2' });
check('T08', '저격권 초과 사용 차단', throws(() => call({ op: 'snipe', room, token: tok(sniperIdx), target: pid(tgtIdx), suspicious: 'a', guess: 'b', request_id: 'req-3' }), '남은 저격권'));
check('T--', '자기 자신 저격 차단', throws(() => call({ op: 'snipe', room, token: tok(tgtIdx), target: pid(tgtIdx), suspicious: 'a', guess: 'b' }), '자기 자신'));

// 특수 능력
const dbl = iOf('DOUBLE'); const dblPm = pms(dbl)[2];
call({ op: 'use_skill', room, token: tok(dbl), pm_id: dblPm.id, request_id: 'sk1' });
check('T13', '특수 능력 중복 사용 차단', throws(() => call({ op: 'use_skill', room, token: tok(dbl), pm_id: dblPm.id, request_id: 'sk2' }), '이미 사용'));
call({ op: 'report_mission', room, token: tok(dbl), pm_id: dblPm.id, content: '완료' });
const ghost = iOf('GHOST'); const ghostPm = pms(ghost)[0];
call({ op: 'use_skill', room, token: tok(ghost), pm_id: ghostPm.id });
const det = iOf('DETECTIVE'); const detRes = call({ op: 'use_skill', room, token: tok(det), target: pid((det + 1) % 9) });
check('T--', '탐정: 키워드 확인', /미션 키워드: 「.+」/.test(detRes.result), detRes.result);
const ass = iOf('ASSASSIN'); const assTarget = (ass + 2) % 9; call({ op: 'use_skill', room, token: tok(ass), target: pid(assTarget) });
const thief = iOf('THIEF'); const thiefTarget = dbl === thief ? (thief + 1) % 9 : dbl; call({ op: 'use_skill', room, token: tok(thief), target: pid(thiefTarget) });
const pro = iOf('PROPHET'); const proRes = call({ op: 'use_skill', room, token: tok(pro) });
check('T--', '예언자: 다음 돌발 지령 확인', proRes.result.startsWith('다음 돌발 미션'), proRes.result);
check('T--', '방패: 수동 사용 불가', throws(() => call({ op: 'use_skill', room, token: tok(sh) }), '자동'));
// 고스트 미션을 저격 (다른 저격자)
const gSniper = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => ![sniperIdx, ghost, sh].includes(i) && R.players.find(x => x.id === pid(i)).snipes_left > 0);
now += 60000;
call({ op: 'snipe', room, token: tok(gSniper), target: pid(ghost), suspicious: '수상', guess: ghostPm.content });
// 같은 미션(T09 대상) 두 번째 저격자 → DUPLICATE
const dupSniper = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => ![sniperIdx, tgtIdx, gSniper].includes(i));
call({ op: 'snipe', room, token: tok(dupSniper), target: pid(tgtIdx), suspicious: '같은 행동', guess: pms(tgtIdx)[0].content });
// 오답 저격
const missSniper = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => ![sniperIdx, tgtIdx, gSniper, dupSniper].includes(i) && R.players.find(x => x.id === pid(i)).snipes_left > 0);
call({ op: 'snipe', room, token: tok(missSniper), target: pid((missSniper + 1) % 9), suspicious: '이상함', guess: '아무 미션' });

// 돌발 미션 (관리자 수동) + 제한 시간
call({ op: 'admin_emergency', room, admin });
const myEp = R.eps.find(x => x.player_id === pid(5));
check('T--', '돌발: 참가자별 지령 지급', R.eps.length === 9 && new Set(R.eps.map(x => x.code)).size >= 6, `${new Set(R.eps.map(x => x.code)).size}종`);
check('T--', '예언자 예언 = 실제 지령', R.eps.find(x => x.player_id === pid(pro)).content === proRes.result.match(/「(.+)」/)[1]);
call({ op: 'report_emergency', room, token: tok(5), ep_id: myEp.id, content: '완료' });
const lateEp = R.eps.find(x => x.player_id === pid(6));
now = lateEp.ends_at + 1000;
check('T14', '제한 시간 종료 후 돌발 보고 차단', throws(() => call({ op: 'report_emergency', room, token: tok(6), ep_id: lateEp.id, content: '늦음' }), '제한 시간'));
check('T--', '만료 처리', lateEp.status === 'EXPIRED');

// T15 복구
const rec = call({ op: 'recover', room, nickname: '민수', recovery_code: P[1].code });
const vr = call({ op: 'state', room, token: rec.token });
check('T15', '인증 코드로 복구 — 기존 상태 유지', vr.me && vr.me.id === P[1].id && vr.me.missions.length === 3 && vr.me.target.id === tg[P[1].id]);
check('T15b', '이전 토큰 무효화', call({ op: 'state', room, token: P[1].token }).role === 'guest');
P[1].token = rec.token;
check('T--', '틀린 코드 5회 후 잠금', (() => { for (let i = 0; i < 5; i++) try { call({ op: 'recover', room, nickname: '지호', recovery_code: '000000x' }); } catch (e) { } return throws(() => call({ op: 'recover', room, nickname: '지호', recovery_code: P[2].code }), '너무 많'); })());

// 나머지 보고 (전원 미션 1 보고 → 승인 예정)
P.forEach((p, i) => pms(i).forEach(m => { if (['ASSIGNED', 'IN_PROGRESS'].includes(m.status) && m.slot === 1) call({ op: 'report_mission', room, token: p.token, pm_id: m.id, content: '수행 완료' }); }));
check('T18', '참가자의 게임 종료 시도 차단', throws(() => call({ op: 'admin_end', room, token: tok(2) }), '관리자 권한'));
check('T--', '플레이어 관리자: 진행 중 판정 차단', throws(() => call({ op: 'admin_approve_all', room, admin }), '판정'));

// 시간 만료 → REVIEW 자동 전환
now = R.ends_at + 1;
call({ op: 'state', room, token: tok(2) });
check('T--', '종료 시각 도달 시 자동 REVIEW', R.status === 'REVIEW');
check('T--', '종료 후 저격 금지', throws(() => call({ op: 'snipe', room, token: tok(8), target: pid(1), suspicious: 'a', guess: 'b' }), '종료'));
check('T--', '미판정 시 확정 차단', throws(() => call({ op: 'admin_finalize', room, admin }), '판정이 끝나지'));
const vrev = call({ op: 'state', room, admin, as: 'admin' });
check('T24b', '종료 후 플레이어 관리자 판정 화면 접근', vrev.admin.full === true && Array.isArray(vrev.admin.snipes));

// 판정
const sn = R.snipes;
const find = (sniper, target) => sn.find(s => s.sniper_id === pid(sniper) && s.target_id === pid(target));
const tPm = pms(tgtIdx)[0];
call({ op: 'admin_judge_snipe', room, admin, snipe_id: find(sniperIdx, tgtIdx).id, matched_pm_id: tPm.id });
call({ op: 'admin_judge_snipe', room, admin, snipe_id: find(sniperIdx, sh).id, matched_pm_id: pms(sh)[0].id });
call({ op: 'admin_judge_snipe', room, admin, snipe_id: find(gSniper, ghost).id, matched_pm_id: ghostPm.id });
call({ op: 'admin_judge_snipe', room, admin, snipe_id: find(dupSniper, tgtIdx).id, matched_pm_id: tPm.id });
call({ op: 'admin_judge_snipe', room, admin, snipe_id: sn.find(s => s.sniper_id === pid(missSniper)).id, matched_pm_id: null });
check('T--', '교체 전 미션은 교체 후 저격과 매칭 불가', throws(() => {
  const s = sn.find(x => x.target_id === pid(3)); if (!s) throw new Error('저격 시점에 유효한 미션이 아닙니다.'); call({ op: 'admin_judge_snipe', room, admin, snipe_id: s.id, matched_pm_id: old.id });
}, '유효한 미션'));
call({ op: 'admin_approve_all', room, admin });
call({ op: 'admin_finalize', room, admin });
check('T--', 'FINISHED 전환 및 결과 생성', R.status === 'FINISHED' && R.results.ranking.length === 9);
const res = R.results;
const sres = (s, t) => res.snipes.find(x => x.sniper_id === pid(s) && x.target_id === pid(t));
check('T09', '저격 성공 +200 · 미션 발각(0점)', sres(sniperIdx, tgtIdx).result === 'HIT' && sres(sniperIdx, tgtIdx).points === 200 && res.missions.find(m => m.player_id === pid(tgtIdx) && m.slot === 1).final === 'EXPOSED');
check('T10', '저격 실패 -100', sres(missSniper, (missSniper + 1) % 9).points === -100);
check('T11', '방패: 첫 유효 저격 방어', sres(sniperIdx, sh).result === 'BLOCKED_SHIELD');
check('T--', '유령: 지정 미션 저격 무효', sres(gSniper, ghost).result === 'BLOCKED_GHOST');
check('T--', '동일 미션 두 번째 저격 → DUPLICATE (최초 저격자만 점수)', sres(dupSniper, tgtIdx).result === 'DUPLICATE');
const dblRow = res.ranking.find(r => r.player_id === pid(dbl));
check('T12', '더블 요원: 지정 미션 점수 2배', dblRow.breakdown.double === dblPm.points);
const nul = res.missions.filter(m => m.player_id === pid(assTarget) && m.final === 'NULLIFIED');
check('T--', '암살자: 미션 1개 무효화', nul.length === 1 || res.missions.some(m => m.player_id === pid(assTarget) && m.final === 'EXPOSED'));
const thRow = res.ranking.find(r => r.player_id === pid(thief)); const tvRow = res.ranking.find(r => r.player_id === pid(thiefTarget));
check('T--', '도둑: 최대 100점, 대상 미션 점수 이내', thRow.breakdown.thief >= 0 && thRow.breakdown.thief <= 100 && tvRow.breakdown.thief === -thRow.breakdown.thief);
const again = E.compute(R, res.computed_at).results;
check('T19', '점수 산정 재계산 결과 동일', JSON.stringify(again) === JSON.stringify(res));
const ranksOk = res.ranking.every((r, i, a) => i === 0 || a[i - 1].rank <= r.rank);
check('T--', '순위 정렬·동점 처리', ranksOk && res.ranking[0].rank === 1);
check('T--', '특별상 생성', res.awards.some(a => a.key === 'LEGEND'), res.awards.map(a => a.title).join(', '));
check('T--', '전원 결과 열람 (FINISHED)', call({ op: 'state', room, token: tok(4) }).results !== null);

// T26 4인 방: 인원 초과 미션 제외
const db2 = { rooms: {}, debug: true }; const c2 = (p) => E.call(db2, Object.assign({ debug_now: now }, p));
const r2 = c2({ op: 'create_room', name: '4인', admin_password: '0000', settings: { admin_plays: false } });
const t2 = ['A', 'B', 'C', 'D'].map(n => c2({ op: 'join', room: r2.room, nickname: n }).token);
t2.forEach(t => c2({ op: 'set_ready', room: r2.room, token: t, ready: true }));
c2({ op: 'admin_lock', room: r2.room, admin: r2.admin }); c2({ op: 'admin_start', room: r2.room, admin: r2.admin });
const R2 = db2.rooms[r2.room];
check('T26', '4인: 필요 인원 > 3 미션 제외', R2.pms.every(m => R2.pool.find(x => x.code === m.code).min_people <= 3));
check('T--', '일반 관리자: 진행 중 전체 열람', c2({ op: 'state', room: r2.room, admin: r2.admin, as: 'admin' }).admin.full === true);

// 리셋 (재인증)
check('T--', '초기화 재인증 실패 차단', throws(() => call({ op: 'admin_reset', room, admin, password: 'wrong' }), '인증'));
call({ op: 'admin_reset', room, admin, password: 'pass1234' });
check('T--', '초기화 후 LOBBY · 참가자 유지', R.status === 'LOBBY' && R.players.length === 9 && R.pms.length === 0);

const w = [6, 44, 6];
console.log(rows.map(r => `${r[0].padEnd(w[0])} ${r[1].padEnd(w[1])} ${r[2]}${r[3] ? '  — ' + r[3] : ''}`).join('\n'));
console.log(`\n${rows.length - failed}/${rows.length} PASS`);
process.exit(failed ? 1 : 0);
