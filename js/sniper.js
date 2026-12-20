/* ============================================================================
 * SECRET 9 — 저격 (js/sniper.js)
 * 대상 · 의심 행동 · 예상 미션 · 근거를 적어 저격권 1개를 소모한다.
 * 성공/실패는 게임 종료 후 판정되며 그 전에는 누구에게도 공개되지 않는다.
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);

  S.screens.sniper = (st) => {
    const me = st.me; const empty = me.snipes_left <= 0;
    const targets = st.roster.filter(p => p.id !== me.id);
    const ammo = Array.from({ length: Math.max(me.snipes_left, 2) }, (_, i) => `<i class="${i < me.snipes_left ? '' : 'off'}"></i>`).join('');
    return `<div class="wrap"><div class="sec-title"><h2 class="red">SNIPER</h2><span class="ammo" aria-label="남은 저격권 ${me.snipes_left}개">${ammo}</span></div>
      <div class="panel fade-up" style="border-color:rgba(255,51,79,.4);background:radial-gradient(400px 200px at 50% 0%,rgba(255,51,79,.12),transparent 70%),#0d1116">
        <div class="between"><div><div class="mono tiny red">REMAINING ROUNDS</div><div class="clock red" data-fixed="1">${me.snipes_left}</div></div>
        <div class="tiny" style="text-align:right">성공 <b class="acc">+200P</b><br>실패 <b class="red">−100P</b></div></div>
        <p class="small mt12">수상한 요원을 골라 <b>그 사람이 수행 중인 미션</b>을 추리하세요. 막연한 “이상한 행동”은 인정되지 않으며, 미션의 <b>핵심 행동·조건</b>이 맞아야 성공입니다.</p>
        <p class="tiny mute mt8">결과는 게임이 끝난 뒤 공개됩니다 · 제출 후 취소 불가 · 같은 미션을 여러 명이 맞히면 먼저 저격한 사람만 인정</p></div>
      <div class="sec-title"><h2>저격 대상 선택</h2><span class="tiny mute">${targets.length}명</span></div>
      ${empty ? '<p class="empty">남은 저격권이 없습니다.</p>' : ''}
      <div class="tgrid fade-up d1">${targets.map(p => `<button data-act="snipe-target" data-id="${esc(p.id)}" ${empty ? 'disabled' : ''}>${S.avatar(p.avatar)}<span class="t"><b>AGENT ${esc(p.agent_code)}</b><span>${esc(p.nickname)}</span></span></button>`).join('')}</div>
      <div class="sec-title"><h2>내 저격 기록</h2><span class="tiny mute">결과 비공개</span></div>
      <div class="list">${me.snipes.length ? me.snipes.slice().reverse().map(s => `<div class="li">${S.avatar((S.player(st, s.target_id) || {}).avatar)}<div class="t"><b>${S.agentLabel(st, s.target_id)}</b><small>예상 미션: ${esc(s.guess)}</small></div><span class="mono tiny mute">${S.fmtTime(s.created_at)}</span></div>`).join('') : '<p class="empty">아직 저격하지 않았습니다.</p>'}</div>
    </div>`;
  };

  S.acts['snipe-target'] = (el) => {
    const st = S.state; const p = S.player(st, el.dataset.id); if (!p) return;
    S.sound.play('scope');
    const sh = S.sheet(`<div class="mono tiny red">TARGET ACQUIRED</div>
      <div class="li mt8" style="border-color:rgba(255,51,79,.5)">${S.avatar(p.avatar, 'lg')}<div class="t"><b class="mono red" style="font-size:20px">AGENT ${esc(p.agent_code)}</b><small>${esc(p.nickname)}</small></div></div>
      <form data-form="snipe" data-target="${esc(p.id)}" data-rid="${S.rid()}" autocomplete="off">
        <label class="f" for="sn-s">의심 행동 <b class="red">*</b></label><textarea id="sn-s" class="inp" name="suspicious" maxlength="300" required placeholder="예: 저녁 내내 나에게 물을 따라 주려고 했다"></textarea>
        <label class="f" for="sn-g">예상 미션 <b class="red">*</b></label><textarea id="sn-g" class="inp" name="guess" maxlength="300" required placeholder="예: 타깃에게 음료를 두 번 이상 따라 주기"></textarea>
        <label class="f" for="sn-e">저격 근거 (선택)</label><textarea id="sn-e" class="inp" name="evidence" maxlength="300" placeholder="본 장면, 시각, 목격자 등"></textarea>
        <p class="hint">미션의 핵심 행동이나 조건을 구체적으로 적어야 성공으로 인정됩니다.</p>
        <div class="err" data-err></div>
        <button class="btn danger solid block mt16">${S.icon.sniper} 저격 제출</button>
      </form>`);
    sh.el.querySelector('form')._close = sh.close;
  };

  S.forms.snipe = (f) => S.busy(f.querySelector('button'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    const ok = await S.confirm({ head: 'FINAL CONFIRMATION', title: '저격 확인', html: '<p>저격권 1개가 소모됩니다.<br>제출 후 취소할 수 없습니다.<br><b>정말 저격하시겠습니까?</b></p>', ok: '저격', danger: true });
    if (!ok) return;
    const st = S.state; const p = S.player(st, f.dataset.target);
    try {
      // request_id 는 시트를 열 때 한 번 생성 → 재전송돼도 서버가 중복 처리하지 않음
      await S.api('snipe', { target: f.dataset.target, suspicious: f.elements.suspicious.value, guess: f.elements.guess.value, evidence: f.elements.evidence.value, request_id: f.dataset.rid });
      f._close();
      await S.fxScope(`TARGET : AGENT ${p ? p.agent_code : ''}`);
      S.toast('저격 기록 완료 — 결과는 게임 종료 후 공개됩니다.', 'ok', 3600);
      S.refresh();
    } catch (e) { err.textContent = e.message; S.fail(e); }
  });
})(window.S9 = window.S9 || {});
