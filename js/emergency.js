/* ============================================================================
 * SECRET 9 — 돌발 미션 (js/emergency.js)
 * 서버가 발령한 긴급 지령을 감지하면 경보음 · 전체 화면 경고 · 붉은 경고등 · 진동 ·
 * 카운트다운을 띄운다. 제한 시간은 서버 시각 기준(새로고침해도 초기화되지 않음).
 * Web Push 는 사용하지 않으며, 화면이 꺼져 있었다면 돌아왔을 때 남은 시간을 보여 준다.
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);
  const ACK = 's9.em.ack';
  S.EMSTATUS = { IN_PROGRESS: '진행 중', SUBMITTED: '보고 완료 · 판정 대기', APPROVED: '성공 +50', REJECTED: '반려', EXPIRED: '시간 초과' };
  const acked = () => { try { return JSON.parse(localStorage.getItem(ACK)) || []; } catch (e) { return []; } };
  const ack = (id) => { const a = acked(); if (!a.includes(id)) { a.push(id); try { localStorage.setItem(ACK, JSON.stringify(a.slice(-50))); } catch (e) { } } };

  S.emergency = {
    /** 새 상태마다 호출: 확인하지 않은 긴급 지령이 있으면 경보 */
    check(st) {
      const ep = st.me && st.me.emergency;
      // 경보가 떠 있는데 지령이 끝났거나(보고·만료·게임 종료) 다른 화면으로 갔으면 경보를 닫는다
      if (S._alarmOpen) { if (!ep || ep.status !== 'IN_PROGRESS' || st.room.status !== 'ACTIVE' || S.now() >= ep.ends_at || S.route() !== 'play') S.emergency.dismiss(); return; }
      // 요원 발급(기밀문서 개봉) 연출 중에는 경보를 미루고, 개봉을 마치면 바로 띄운다
      if (!ep || ep.status !== 'IN_PROGRESS' || S.route() !== 'play' || !st.me.intro_seen) return;
      if (S.now() >= ep.ends_at || acked().includes(ep.id)) return;
      S._alarmOpen = true;
      S.closeAll();
      S.sound.play('alarm'); S.vibrate([300, 150, 300, 150, 600]);
      let n = 0; const rep = setInterval(() => { if (++n > 2 || !S._alarmOpen) return clearInterval(rep); S.sound.play('alarm'); }, 2700);
      S._alarmEnds = ep.ends_at;
      S.fxAlarm(`<div class="mono tiny red">⚠ PRIORITY ALERT #${ep.seq}</div>
        <div class="em-title mt8">EMERGENCY<br>MISSION</div>
        <p class="mt12" style="font-size:18px;font-weight:700">긴급 지령이 도착했습니다</p>
        <p class="mute">제한 시간 내 임무를 수행하십시오</p>
        <div class="mono tiny mute mt16">TIME REMAINING</div><div class="clock" data-fixed="1" data-until="${ep.ends_at}">${S.fmtLeft(ep.ends_at - S.now())}</div>
        <button class="btn amber block" data-ack>지령 확인</button>`).then(() => {
        S._alarmOpen = false; clearInterval(rep); ack(ep.id); S.sound.play('open');
        S.emergency.openSheet();
      });
      S.tick();
    },
    /** 경보 강제 종료 (지령 만료 · 게임 종료 시) */
    dismiss() {
      if (S._alarmLayer) S._alarmLayer.remove();
      S._alarmLayer = null; S._alarmOpen = false;
    },
    /** HOME 상단 배너 */
    banner(st) {
      const ep = st.me && st.me.emergency; if (!ep) return '';
      if (ep.status === 'IN_PROGRESS') return `<button class="em-banner" data-act="em-open">${S.icon.siren.replace('<svg', '<svg width="30" height="30"')}<div style="flex:1"><b>긴급 지령 #${ep.seq} 진행 중</b><br><small>탭하여 지령 확인 · 보고</small></div>${S.clock(ep.ends_at)}</button>`;
      return `<div class="em-banner" style="cursor:default">${S.icon.siren.replace('<svg', '<svg width="26" height="26"')}<div><b>긴급 지령 #${ep.seq}</b><br><small>${esc(S.EMSTATUS[ep.status] || ep.status)}</small></div></div>`;
    },
    /** 돌발 미션 카드 */
    card(ep, st) {
      const open = ep.status === 'IN_PROGRESS' && S.now() < ep.ends_at && st.room.status === 'ACTIVE';
      const tg = ep.needs_target && st.me.target ? `AGENT ${esc(st.me.target.agent_code)} · ${esc(st.me.target.nickname)}` : '제한 없음';
      return `<article class="mcard em"><div class="mh"><span class="no">EMERGENCY MISSION #${String(ep.seq).padStart(2, '0')}</span><span class="status amber">${esc(S.EMSTATUS[ep.status] || ep.status)}</span></div>
        <div class="mb"><dl class="meta"><dt>보상</dt><dd>+${ep.reward} P</dd><dt>TARGET</dt><dd>${tg}</dd><dt>마감</dt><dd>${S.fmtTime(ep.ends_at)}</dd></dl>
          <p class="order">${esc(ep.content)}</p>
          ${open ? `<div class="between"><span class="mono tiny mute">TIME REMAINING</span>${S.clock(ep.ends_at, 'crit')}</div>` : ''}
          ${ep.report ? `<p class="small mute mt8">보고: ${esc(ep.report.content)}</p>` : ''}</div>
        ${open ? `<div class="mf"><button class="btn amber" data-act="em-report" data-id="${esc(ep.id)}">${S.icon.check} 긴급 지령 성공 보고</button></div>` : ''}</article>`;
    },
    openSheet() {
      const st = S.state; const ep = st && st.me && st.me.emergency; if (!ep) return;
      S.sheet(`${S.emergency.card(ep, st)}<button class="btn ghost block" data-close>닫기</button>`);
      S.tick();
    },
  };

  Object.assign(S.acts, {
    'em-open': () => S.emergency.openSheet(),
    'em-report': (el) => {
      const id = el.dataset.id; S.closeAll();
      const sh = S.sheet(`<div class="mono tiny amber">EMERGENCY REPORT</div><h2 class="mt8">긴급 지령 보고</h2><p class="small mute">${esc(S.state.me.emergency.content)}</p>
        <form data-form="em-report" data-id="${esc(id)}"><label class="f" for="em-c">수행 내용 <b class="red">*</b></label><textarea id="em-c" class="inp" name="content" maxlength="300" required placeholder="어떻게 수행했는지 적어 주세요."></textarea>
        <div class="between mt8"><span class="mono tiny mute">남은 시간</span>${S.clock(S.state.me.emergency.ends_at, 'crit')}</div>
        <div class="err" data-err></div><button class="btn amber block mt16">보고 제출</button></form>`);
      sh.el.querySelector('form')._close = sh.close; S.tick();
    },
  });
  S.forms['em-report'] = (f) => S.busy(f.querySelector('button'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    try { await S.api('report_emergency', { ep_id: f.dataset.id, content: f.elements.content.value }); f._close(); S.sound.play('success'); S.toast('긴급 지령 보고 완료 — 판정 대기', 'ok'); S.refresh(); }
    catch (e) { err.textContent = e.message; S.fail(e); }
  });
})(window.S9 = window.S9 || {});
