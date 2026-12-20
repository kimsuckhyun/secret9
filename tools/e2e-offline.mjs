// 오프라인 단일 파일 E2E 테스트 (모바일 뷰포트, Playwright)
//   PW_DIR=<playwright 가 설치된 폴더> node tools/e2e-offline.mjs [스크린샷폴더]
// 5인 게임 한 판을 실제 화면 조작으로 끝까지 진행하고, 콘솔 오류·가로 스크롤·44px 터치 타깃을 검사한다.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const req = createRequire((process.env.PW_DIR || process.cwd()) + '/');
const { chromium, devices } = req('playwright');
const root = new URL('..', import.meta.url).pathname;
const OUT = process.argv[2] || root + 'tools/screens';
mkdirSync(OUT, { recursive: true });

const errors = []; const log = (...a) => console.log('·', ...a);
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ko-KR' });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::/.test(m.text())) errors.push('console: ' + m.text()); });
await page.addInitScript(() => { if (!localStorage.getItem('s9.prefs')) localStorage.setItem('s9.prefs', JSON.stringify({ sound: true, anim: true, crt: true, vibe: true })); });
await page.goto('file://' + root + 'SECRET9_OFFLINE.html');
const shot = async (n) => { await page.waitForTimeout(350); await page.screenshot({ path: `${OUT}/${n}.png` }); log('shot', n); };
const act = (a, extra = '') => page.locator(`[data-act="${a}"]${extra}`).first();
const dlgOk = async () => { await page.locator('.dialog [data-v="1"]').click(); await page.waitForTimeout(150); };
const checks = [];
const layoutCheck = async (name) => {
  const r = await page.evaluate(() => {
    const over = document.documentElement.scrollWidth > window.innerWidth + 1;
    const small = [...document.querySelectorAll('button, a, input:not([type=hidden]):not(.sr), select, textarea')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && e.offsetParent !== null && (b.height < 40 || b.width < 40) && !e.closest('.av-pick,.stage-steps,.tags,.chip'); }).map(e => (e.dataset.act || e.tagName) + ':' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height));
    return { over, small };
  });
  checks.push([name, r.over ? 'H-SCROLL' : 'ok', r.small.slice(0, 5).join(' ')]);
};

// 1) 메인
await page.waitForSelector('.opening'); await page.waitForTimeout(2500); await shot('01-main'); await layoutCheck('main');
// 2) 작전 개설 (관리자 참여)
await act('nav', '[data-to="create"]').click();
await page.fill('[name=name]', '2026 겨울 MT 작전');
await page.fill('[name=pw]', 'pass1234'); await page.fill('[name=pw2]', 'pass1234');
await shot('02-create'); await layoutCheck('create');
await page.locator('form[data-form=create] button.pri').click();
await page.waitForSelector('.dialog'); await shot('03-created'); await dlgOk();
// 3) 요원 5명 등록 (한 기기 돌려 쓰기)
const names = [['윤경', '1111'], ['민수', '2222'], ['지호', '3333'], ['서연', '4444'], ['하늘', '5555']];
for (let i = 0; i < names.length; i++) {
  if (i > 0) { await act('new-agent').click(); }
  await page.waitForSelector('form[data-form=join]');
  await page.fill('[name=nickname]', names[i][0]); await page.fill('[name=pin]', names[i][1]);
  await page.locator(`.av-pick button`).nth(i * 2).click();
  if (i === 0) await shot('04-join');
  await page.locator('form[data-form=join] button.pri').click();
  await page.waitForSelector('[data-act=ready]');
  await act('ready').click(); await page.waitForTimeout(200);
  if (i === 4) { await shot('05-lobby'); await layoutCheck('lobby'); }
  await act('hand-over').click(); await dlgOk(); await page.waitForSelector('[data-act=pick-agent]');
}
await shot('06-pick');
// 4) 통제실: 마감 → 개시
await act('go-admin').click(); await page.waitForSelector('form[data-form=admin-login]');
await page.fill('[name=pw]', 'pass1234'); await page.locator('form[data-form=admin-login] button').click();
await page.waitForSelector('[data-act=adm-lock]'); await shot('07-admin-lobby'); await layoutCheck('admin-lobby');
await act('adm-lock').click(); await page.waitForSelector('[data-act=adm-start]'); await act('adm-start').click(); await dlgOk();
await page.waitForSelector('[data-act=adm-emergency]'); await shot('08-admin-active'); await layoutCheck('admin-active');
const restricted = await page.locator('text=관리자 참여 모드').count();
checks.push(['admin restricted notice', restricted ? 'ok' : 'MISSING', '']);
// 5) 요원 1: 기밀문서 개봉
await act('go-play').click(); await page.waitForSelector('[data-act=pick-agent]');
async function login(nick, pin) {
  await page.locator(`[data-act=pick-agent][data-nick="${nick}"]`).click();
  await page.fill('.dialog input', pin); await page.locator('.dialog form button.pri').click();
}
await login('윤경', '1111');
await page.waitForSelector('#folder'); await shot('09-intro-sealed');
await page.locator('#folder').click(); await page.waitForSelector('#intro-go:not(.hidden)', { timeout: 20000 }); await shot('10-intro-open');
await act('intro-done').click(); await page.waitForSelector('.mcard'); await shot('11-missions-locked'); await layoutCheck('missions');
await act('open-mission').click(); await page.waitForTimeout(1600); await shot('12-mission-open');
await page.locator('[data-act=report]').first().click(); await page.waitForSelector('form[data-form=report]');
await page.fill('form[data-form=report] [name=content]', '저녁 먹으면서 타깃이 먼저 가위바위보를 제안하게 만들었다.');
await page.locator('form[data-form=report] .tags label').first().click();
await shot('13-report-sheet');
await page.locator('form[data-form=report] button.pri').click(); await page.waitForTimeout(500); await shot('14-reported');
// 교체
await act('open-mission').click(); await page.waitForTimeout(1400);
const rep = page.locator('[data-act=replace]:not([disabled])').first();
if (await rep.count()) { await rep.click(); await dlgOk(); await page.waitForTimeout(500); checks.push(['replace', 'ok', '']); } else checks.push(['replace', 'SKIPPED', 'disabled']);
// 6) 저격
await act('tab', '[data-tab=sniper]').click(); await page.waitForSelector('[data-act=snipe-target]'); await shot('15-sniper'); await layoutCheck('sniper');
await page.locator('[data-act=snipe-target]').first().click(); await page.waitForSelector('form[data-form=snipe]');
await page.fill('[name=suspicious]', '자꾸 나한테 하이파이브를 하자고 함'); await page.fill('[name=guess]', '타깃과 하이파이브 3번 하기');
await page.locator('form[data-form=snipe] button').click(); await page.waitForSelector('.dialog.warn'); await shot('16-snipe-confirm');
await dlgOk(); await page.waitForTimeout(700); await shot('17-scope'); await page.waitForTimeout(1600);
// 7) 능력
await act('tab', '[data-tab=skill]').click(); await page.waitForTimeout(300); await shot('18-skill');
const use = page.locator('[data-act=skill-use]');
if (await use.count()) {
  await use.click(); await page.waitForTimeout(300);
  const pick = page.locator('.sheet [data-pick]').first(); if (await pick.count()) await pick.click();
  await page.waitForSelector('.dialog'); await dlgOk(); await page.waitForSelector('.dialog'); await shot('19-skill-result'); await dlgOk();
  checks.push(['skill', 'ok', '']);
} else checks.push(['skill', 'auto/none', '']);
await act('tab', '[data-tab=home]').click(); await page.waitForTimeout(300); await shot('20-home'); await layoutCheck('home');
await act('tab', '[data-tab=log]').click(); await page.waitForTimeout(300); await shot('21-log');
// 8) 돌발 미션 발령 → 경보 (오프라인: 기기 잠금 → 통제실 비밀번호 재입력)
async function toAdmin() {
  if (await page.locator('#top [data-act=hand-over]').count()) { await act('hand-over').click(); await dlgOk(); }
  await page.waitForSelector('[data-act=pick-agent]'); await page.locator('#main [data-act=go-admin]').click();
  await page.waitForSelector('form[data-form=admin-login]'); await page.fill('[name=pw]', 'pass1234'); await page.locator('form[data-form=admin-login] button').click();
}
const adminVisible = await page.locator('#top [data-act=go-admin]').count();
checks.push(['offline: console hidden while agent holds device', adminVisible ? 'VISIBLE' : 'ok', '']);
await toAdmin(); await page.waitForSelector('[data-act=adm-emergency]');
await act('adm-emergency').click(); await dlgOk(); await page.waitForTimeout(500);
await act('go-play').click(); await login('윤경', '1111'); await page.waitForSelector('.alarm', { timeout: 8000 }); await page.waitForTimeout(600); await shot('22-emergency-alarm');
await page.locator('[data-ack]').click(); await page.waitForSelector('.sheet .mcard.em'); await shot('23-emergency-card');
await page.locator('.sheet [data-act=em-report]').click(); await page.fill('form[data-form=em-report] [name=content]', '세 명 동시에 웃김');
await page.locator('form[data-form=em-report] button').click(); await page.waitForTimeout(500);
// 다른 요원으로 교대 (오프라인 잠금 → 재인증)
await act('hand-over').click(); await dlgOk(); await page.waitForSelector('[data-act=pick-agent]');
await login('민수', '2222'); await page.waitForSelector('#folder'); await page.locator('#folder').click();
await page.waitForSelector('#intro-go:not(.hidden)', { timeout: 20000 }); await act('intro-done').click(); await page.waitForSelector('.mcard');
// 민수의 화면에 윤경의 미션 내용이 없어야 함 (비밀 분리)
const leak = await page.evaluate(() => document.body.innerText.includes('타깃이 먼저 가위바위보를 제안하게'));
checks.push(['secret isolation (other agent view)', leak ? 'LEAK' : 'ok', '']);
const alarm2 = await page.locator('.alarm').count(); if (alarm2) { await page.locator('[data-ack]').click(); await page.waitForTimeout(300); await page.locator('.sheet [data-close]').last().click().catch(() => {}); }
await act('open-mission').click(); await page.waitForTimeout(1400);
await page.locator('[data-act=report]').first().click(); await page.fill('form[data-form=report] [name=content]', '완료'); await page.locator('form[data-form=report] button.pri').click(); await page.waitForTimeout(400);
// 9) 작전 종료 → 판정 → 확정
await toAdmin(); await page.waitForSelector('[data-act=adm-end]'); await act('adm-end').click(); await dlgOk();
await page.waitForSelector('[data-act=adm-finalize]'); await shot('24-review');
await act('adm-tab', '[data-t=snipes]').click(); await page.waitForTimeout(300);
while (await page.locator('.judge:not(.ok):not(.no) [data-act=judge-s][data-pm=""]').count()) { await page.locator('.judge:not(.ok):not(.no) [data-act=judge-s]').first().click(); await page.waitForTimeout(300); }
await shot('25-judge-snipes'); await layoutCheck('judge');
await act('adm-tab', '[data-t=missions]').click(); await page.waitForTimeout(200);
if (await page.locator('[data-act=adm-approve-all]:not([disabled])').count()) { await act('adm-approve-all').click(); await dlgOk(); await page.waitForTimeout(300); }
await act('adm-finalize').click(); await dlgOk(); await page.waitForSelector('[data-act=adm-show-results]'); await shot('26-admin-finished');
// 10) 시상식
await act('adm-show-results').click(); await page.waitForSelector('[data-act=rv-next]'); await shot('27-results-start');
await act('rv-next').click(); await page.waitForTimeout(700); await shot('28-results-mission1');
await act('rv-all').click(); await act('rv-nextstep').click(); await page.waitForTimeout(2600); await shot('29-results-chain'); await layoutCheck('chain');
await act('rv-nextstep').click(); await act('rv-all').click(); await page.waitForTimeout(400); await shot('30-results-snipes');
await act('rv-nextstep').click(); await act('rv-all').click(); await page.waitForTimeout(400); await shot('31-results-jobs');
await act('rv-nextstep').click();
for (let i = 0; i < 4; i++) { await act('rv-next').click(); await page.waitForTimeout(500); }
await shot('32-results-podium');
await act('rv-next').click(); await page.waitForTimeout(2600); await shot('33-results-winner'); await page.waitForTimeout(2500);
await act('rv-nextstep').click(); await act('rv-all').click(); await page.waitForTimeout(500); await shot('34-results-awards'); await layoutCheck('awards');
// 새로고침 후 복구
await page.reload(); await page.waitForTimeout(1500); const afterReload = await page.locator('[data-act=rv-restart], [data-act=rv-next], [data-act=rv-nextstep]').count();
checks.push(['reload keeps results screen', afterReload ? 'ok' : 'FAIL', '']);
// 데스크톱 폭
await page.setViewportSize({ width: 1280, height: 860 }); await page.waitForTimeout(300); await shot('35-desktop-results');

await browser.close();
console.log('\nLAYOUT / FLOW CHECKS'); checks.forEach(c => console.log(c.join(' | ')));
console.log('\nERRORS', errors.length); errors.forEach(e => console.log('  ' + e));
process.exit(errors.length ? 1 : 0);
