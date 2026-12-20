// 실시간 모드 E2E (로컬 스택) — 휴대폰 5대(관리자 1 + 요원 4)를 별도 브라우저 컨텍스트로 띄워 한 판 진행
//   tools/local-stack.sh start
//   PW_DIR=<playwright 폴더> node tools/e2e-live.mjs [스크린샷폴더]
// 검사: QR 링크 참가, 대기실 동기화, 네트워크 응답 수준의 비밀 분리, 새로고침 복구, 인증 코드 복구,
//       돌발 미션 경보 전파, 종료 후 저격 차단, 판정·확정, 전원 결과 공개
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const req = createRequire((process.env.PW_DIR || process.cwd()) + '/');
const { chromium, devices } = req('playwright');
const root = new URL('..', import.meta.url).pathname;
const OUT = process.argv[2] || root + 'tools/screens-live';
mkdirSync(OUT, { recursive: true });
// S9_BASE=<배포된 사이트 주소> 를 주면 로컬 서버 대신 실제 배포본(Supabase)을 대상으로 시험한다
const PORT = 8091, BASE = process.env.S9_BASE || `http://localhost:${PORT}/`;
const srv = process.env.S9_BASE ? { kill() { } } : spawn(process.execPath, [root + 'tools/dev-server.mjs', String(PORT), process.env.S9_API || 'http://localhost:3001'], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 600));

const checks = []; const errors = [];
const ok = (name, cond, info = '') => { checks.push([name, cond ? 'PASS' : 'FAIL', info]); };
const browser = await chromium.launch();
async function phone(label) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'ko-KR' });
  await ctx.addInitScript(() => localStorage.setItem('s9.prefs', JSON.stringify({ sound: false, anim: false, crt: true, vibe: false })));
  const page = await ctx.newPage(); page.label = label; page.rpc = [];
  page.on('pageerror', e => errors.push(`${label} pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::|WebSocket|realtime|supabase|status of 400/i.test(m.text())) errors.push(`${label} console: ${m.text()}`); });
  page.on('response', async (r) => { if (r.url().includes('/rpc/s9_call')) { try { page.rpc.push(await r.text()); } catch (e) { } } });
  return page;
}
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });
const act = (p, a, extra = '') => p.locator(`[data-act="${a}"]${extra}`).first();
const dlgOk = async (p) => { await p.locator('.dialog [data-v="1"]').click(); await p.waitForTimeout(150); };
const state = (p, as) => p.evaluate((as) => S9.api('state', { as }), as);

try {
  // 관리자: 진행 전용(게임 미참여) 작전 개설
  const A = await phone('admin');
  await A.goto(BASE); await A.waitForSelector('.opening');
  ok('live mode badge', await A.locator('.mode-badge.live').count() === 1);
  await act(A, 'nav', '[data-to="create"]').click();
  await A.fill('[name=name]', 'LIVE 테스트 작전'); await A.fill('[name=pw]', 'admin99'); await A.fill('[name=pw2]', 'admin99');
  await A.locator('input[name=admin_plays]').uncheck();
  await A.locator('form[data-form=create] button.pri').click(); await A.waitForSelector('.dialog');
  const code = (await A.locator('.dialog .roomcode').textContent()).trim(); await dlgOk(A);
  await A.waitForSelector('[data-qr]'); await A.waitForTimeout(1500);
  const qrUrl = await A.locator('[data-qr]').getAttribute('data-qr');
  ok('QR 생성 + 참가 링크', !!qrUrl && qrUrl.includes('?room=' + code) && (await A.locator('[data-qr] img, [data-qr] canvas').count()) > 0, qrUrl);
  await shot(A, 'L01-admin-lobby');

  // 요원 4명: QR 링크로 접속
  const names = ['윤경', '민수', '지호', '서연']; const P = []; const codes = {};
  for (const n of names) {
    const p = await phone(n); await p.goto(qrUrl); await p.waitForSelector('form[data-form=join]');
    if (n === '윤경') ok('QR 링크 → 작전 코드 자동 입력', (await p.inputValue('[name=room]')) === code);
    await p.fill('[name=nickname]', n); await p.locator('form[data-form=join] button.pri').click();
    await p.waitForSelector('.dialog .roomcode'); codes[n] = (await p.locator('.dialog .roomcode').textContent()).trim(); await dlgOk(p);
    await p.waitForSelector('[data-act=ready]'); P.push(p);
  }
  // 중복 닉네임
  const dup = await phone('dup'); await dup.goto(qrUrl); await dup.waitForSelector('form[data-form=join]');
  await dup.fill('[name=nickname]', '민수'); await dup.locator('form[data-form=join] button.pri').click(); await dup.waitForTimeout(800);
  ok('중복 닉네임 차단', /이미 사용 중/.test(await dup.locator('[data-err]').textContent()));
  await dup.context().close();
  for (const p of P) { await act(p, 'ready').click(); await p.waitForTimeout(200); }
  await A.waitForFunction(() => document.querySelectorAll('#main .li .chip.acc').length >= 4, null, { timeout: 15000 });
  ok('대기실 동기화 (관리자 화면에 4명 READY)', true);
  if (process.env.S9_BASE) {
    const rt = await P[0].evaluate(() => S9.backend.channel && S9.backend.channel.state);
    ok('Supabase Realtime 구독 (웹소켓)', rt === 'joined', String(rt));
  }
  await shot(P[0], 'L02-player-lobby');

  // 시작
  await act(A, 'adm-lock').click(); await A.waitForSelector('[data-act=adm-start]'); await act(A, 'adm-start').click(); await dlgOk(A);
  await A.waitForSelector('[data-act=adm-emergency]', { timeout: 15000 }); await shot(A, 'L03-admin-active');
  const full = await state(A, 'admin');
  ok('진행 전용 관리자: 전체 열람', full.admin.full === true && full.admin.players.length === 4);
  const pmOwner = {}; full.admin.players.forEach(pl => pl.missions.forEach(m => { pmOwner[m.id] = pl.id; }));
  const chain = full.admin.players.map(pl => [pl.id, pl.target_id]);
  const tset = new Set(chain.map(c => c[1]));
  let cur = chain[0][0], seen = new Set(); for (let i = 0; i < 4; i++) { seen.add(cur); cur = chain.find(c => c[0] === cur)[1]; }
  ok('타깃 단일 순환', cur === chain[0][0] && seen.size === 4 && tset.size === 4 && chain.every(c => c[0] !== c[1]));

  // 각 요원: 요원 발급 → 미션
  for (const p of P) {
    await p.waitForSelector('#folder', { timeout: 15000 }); await p.locator('#folder').click();
    await p.waitForSelector('#intro-go:not(.hidden)'); await act(p, 'intro-done').click(); await p.waitForSelector('.mcard');
  }
  await shot(P[0], 'L04-missions');
  // 보고 (윤경, 민수)
  for (const p of P.slice(0, 2)) {
    await act(p, 'open-mission').click(); await p.waitForSelector('[data-act=report]', { timeout: 8000 });
    await act(p, 'report').click(); await p.fill('form[data-form=report] [name=content]', `${p.label} 수행 완료 보고`);
    await p.locator('form[data-form=report] button.pri').click(); await p.waitForTimeout(600);
  }
  // 저격: 지호 → 윤경
  const meY = await state(P[0]); const yId = meY.me.id; const yPm = meY.me.missions[0];
  await act(P[2], 'tab', '[data-tab=sniper]').click(); await P[2].locator(`[data-act=snipe-target][data-id="${yId}"]`).click();
  await P[2].fill('[name=suspicious]', '수상함'); await P[2].fill('[name=guess]', yPm.content);
  await P[2].locator('form[data-form=snipe] button').click(); await dlgOk(P[2]); await P[2].waitForTimeout(800);
  const sj = await state(P[2]); ok('저격권 차감 (서버)', sj.me.snipes_left === 1);

  // 네트워크 응답 수준 비밀 분리: 요원 응답에 남의 미션 id·직업 키가 없어야 함
  for (const p of P) {
    const st = await state(p); const mine = new Set(st.me.missions.map(m => m.id));
    const others = Object.keys(pmOwner).filter(id => !mine.has(id));
    const blob = p.rpc.join('\n');
    const leakPm = others.filter(id => blob.includes(id));
    const otherJobs = full.admin.players.filter(x => x.id !== st.me.id && x.job).map(x => x.job.key).filter(k => k !== (st.me.job && st.me.job.key));
    const leakJob = otherJobs.filter(k => blob.includes(`"key":"${k}"`));
    const leakTarget = full.admin.players.filter(x => x.id !== st.me.id).some(x => blob.includes(`"target_id":"${x.target_id}"`));
    ok(`비밀 분리 (네트워크) — ${p.label}`, !leakPm.length && !leakJob.length && !leakTarget && !blob.includes('"score_events"'), `pm ${leakPm.length}, job ${leakJob.length}`);
  }
  // 새로고침 복구
  await P[1].reload(); await P[1].waitForSelector('.bnav:not(.hidden)', { timeout: 15000 });
  ok('새로고침 후 진행 화면 복구', await P[1].locator('.mcard, .idcard').count() > 0);
  // 인증 코드 복구 (새 기기)
  const N = await phone('민수-새기기'); await N.goto(BASE + '#/recover'); await N.waitForSelector('form[data-form=recover]');
  await N.fill('[name=room]', code); await N.fill('[name=nickname]', '민수'); await N.fill('[name=code]', codes['민수']);
  await N.locator('form[data-form=recover] button').click(); await N.waitForSelector('.bnav:not(.hidden)', { timeout: 15000 });
  const nst = await state(N); ok('인증 코드로 다른 기기 복구', nst.me && nst.me.nickname === '민수');
  await P[1].evaluate(() => S9.refresh()); await P[1].waitForTimeout(800);
  ok('이전 기기 세션 무효화', await P[1].evaluate(() => !S9.state.me));
  await N.context().close();

  // 돌발 미션 전파
  await act(A, 'adm-emergency').click(); await dlgOk(A);
  await P[3].waitForSelector('.alarm', { timeout: 12000 }); await shot(P[3], 'L05-emergency');
  ok('돌발 미션 경보 전파 (다른 기기)', true);
  await P[3].locator('[data-ack]').click(); await P[3].locator('.sheet [data-act=em-report]').click();
  await P[3].fill('form[data-form=em-report] [name=content]', '완료'); await P[3].locator('form[data-form=em-report] button').click(); await P[3].waitForTimeout(500);

  // 진행 중 판정 (진행 전용 관리자)
  await A.evaluate(() => S9.refresh()); await A.waitForSelector('[data-act=judge-m]', { timeout: 10000 });
  await A.locator('[data-act=judge-m][data-v="1"]').first().click(); await A.waitForTimeout(600);
  // 종료
  await act(A, 'adm-end').click(); await dlgOk(A); await A.waitForSelector('[data-act=adm-finalize]', { timeout: 10000 });
  const late = await P[2].evaluate(async (t) => { try { await S9.api('snipe', { target: t, suspicious: 'a', guess: 'b' }); return 'accepted'; } catch (e) { return e.message; } }, yId);
  ok('종료 후 저격 서버 차단', late !== 'accepted', late);
  await P[0].waitForSelector('.stamp', { timeout: 12000 }); await shot(P[0], 'L06-review');
  // 판정: 저격 → 윤경 1번 미션 매칭, 나머지 승인
  await act(A, 'adm-tab', '[data-t=snipes]').click(); await A.waitForTimeout(300);
  await A.locator(`[data-act=judge-s][data-pm="${yPm.id}"]`).click(); await A.waitForTimeout(500);
  await act(A, 'adm-tab', '[data-t=missions]').click(); await A.waitForTimeout(300);
  if (await A.locator('[data-act=adm-approve-all]:not([disabled])').count()) { await act(A, 'adm-approve-all').click(); await dlgOk(A); await A.waitForTimeout(600); }
  await act(A, 'adm-finalize').click(); await dlgOk(A); await A.waitForSelector('[data-act=adm-show-results]', { timeout: 10000 });
  await shot(A, 'L07-admin-finished');
  for (const p of P) await p.waitForSelector('[data-act=rv-next], [data-act=rv-nextstep]', { timeout: 15000 });
  ok('전원 결과 화면 전환', true);
  const res = (await state(P[0])).results;
  const hit = res.snipes.find(s => s.sniper_id === sj.me.id);
  const yMission = res.missions.find(m => m.player_id === yId && m.slot === yPm.slot);
  ok('저격 판정 반영 (+200 또는 방패/유령)', hit && (hit.result === 'HIT' ? hit.points === 200 && yMission.final === 'EXPOSED' : /BLOCKED/.test(hit.result)), hit && hit.result);
  const again = (await state(P[3])).results;
  ok('결과 결정성 (두 요원이 받은 결과 동일)', JSON.stringify(again.ranking) === JSON.stringify(res.ranking));
  await act(P[0], 'rv-step', '[data-i="4"]').click(); await act(P[0], 'rv-all').click(); await P[0].waitForTimeout(800); await shot(P[0], 'L08-ranking');
} catch (e) { errors.push('FLOW: ' + e.message.split('\n')[0]); }
await browser.close(); srv.kill();
console.log('LIVE E2E'); checks.forEach(c => console.log(c.join(' | ')));
console.log('\nERRORS', errors.length); errors.forEach(e => console.log('  ' + e));
process.exit(errors.length || checks.some(c => c[1] === 'FAIL') ? 1 : 0);
