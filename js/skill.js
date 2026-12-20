/* ============================================================================
 * SECRET 9 — 비밀 직업 능력 (js/skill.js)
 * 능력은 본인에게만 보이며 1회 사용. 실제 효과 계산은 서버가 하고
 * (암살 대상 미션 선택, 도둑 금액 등) 결과는 최종 공개 때 반영된다.
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);
  const MISSION_OK = { DOUBLE: ['ASSIGNED', 'IN_PROGRESS'], GHOST: ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED'] };

  S.screens.skill = (st) => {
    const me = st.me, j = me.job;
    if (!j) return `<div class="wrap"><div class="sec-title"><h2>SECRET JOB</h2></div><p class="empty">이번 작전에는 비밀 직업이 없습니다.</p></div>`;
    const pips = Array.from({ length: j.max_uses }, (_, i) => `<i class="${i < j.uses_left ? '' : 'off'}"></i>`).join('');
    let action;
    if (j.kind === 'auto') action = `<div class="panel mt12"><p>${S.icon.shield.replace('<svg', '<svg width="18" height="18" style="vertical-align:-3px"')} <b>자동 발동 능력</b></p><p class="small mute mt8">조건이 되면 서버가 자동으로 적용합니다. 발동 여부는 최종 공개 때 확인할 수 있습니다.</p></div>`;
    else if (j.uses_left > 0 && st.room.status === 'ACTIVE') action = `<button class="btn gold block mt16" data-act="skill-use" style="min-height:58px;font-size:18px">${S.icon.skill} 능력 사용</button><p class="tiny mute center mt8">1회만 사용할 수 있으며 취소할 수 없습니다.</p>`;
    else action = '<p class="empty mt16">능력을 모두 사용했습니다.</p>';
    return `<div class="wrap"><div class="sec-title"><h2>SECRET JOB</h2><span class="tiny mute">본인만 볼 수 있음</span></div>
      <div class="jobcard fade-up"><div class="en">${esc(j.en)}</div><div class="nm">${esc(j.name)}</div><p>${esc(j.desc)}</p><div class="uses">${pips}<span class="mono tiny" style="color:#9d8b54;margin-left:6px">${j.uses_left}/${j.max_uses}</span></div></div>
      ${action}
      ${me.prophecy ? `<div class="mcard em mt16"><div class="mh"><span class="no">PROPHECY</span><span class="status amber">다음 돌발 지령</span></div><div class="mb"><p class="order">${esc(me.prophecy.content)}</p><p class="small">제한 ${me.prophecy.limit_min}분 · +${me.prophecy.reward}P</p></div></div>` : ''}
      <div class="sec-title"><h2>능력 사용 기록</h2></div>
      <div class="list">${me.skill_logs.length ? me.skill_logs.map(l => `<div class="li"><span class="mono tiny mute">${S.fmtTime(l.at)}</span><div class="t"><b style="white-space:normal">${esc(l.text)}</b></div></div>`).join('') : '<p class="empty">아직 사용하지 않았습니다.</p>'}</div>
    </div>`;
  };

  /** 능력 사용 흐름: 종류(player/mission/none)에 따라 대상 선택 → 확인 → 서버 처리 → 결과 */
  S.acts['skill-use'] = () => {
    const st = S.state, me = st.me, j = me.job; if (!j) return;
    const rid = S.rid();
    if (j.kind === 'player') {
      const list = st.roster.filter(p => p.id !== me.id);
      const sh = S.sheet(`<div class="mono tiny gold">${esc(j.en)}</div><h2 class="mt8">대상 요원 선택</h2><p class="small mute mb12">${esc(j.desc)}</p>
        <div class="tgrid">${list.map(p => `<button data-pick="${esc(p.id)}">${S.avatar(p.avatar)}<span class="t"><b>AGENT ${esc(p.agent_code)}</b><span>${esc(p.nickname)}</span></span></button>`).join('')}</div><button class="btn ghost block mt16" data-close>취소</button>`);
      sh.el.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (!b) return; const p = S.player(st, b.dataset.pick); sh.close(); run({ target: p.id, request_id: rid }, `<b>AGENT ${esc(p.agent_code)} · ${esc(p.nickname)}</b> 에게 <b class="gold">${esc(j.name)}</b> 능력을 사용합니다.`); });
      return;
    }
    if (j.kind === 'mission') {
      const ok = MISSION_OK[j.key] || ['ASSIGNED', 'IN_PROGRESS'];
      const list = me.missions.filter(m => ok.includes(m.status));
      if (!list.length) { S.toast('지정할 수 있는 미션이 없습니다.', 'err'); return; }
      const sh = S.sheet(`<div class="mono tiny gold">${esc(j.en)}</div><h2 class="mt8">대상 미션 선택</h2><p class="small mute mb12">${esc(j.desc)}</p>
        <div class="list">${list.map(m => `<button class="li btnlike" data-pick="${esc(m.id)}"><span class="mono gold">#${m.slot}</span><span class="t"><b style="white-space:normal">${m.status === 'ASSIGNED' ? '미개봉 기밀문서' : esc(m.content)}</b><small>${S.DIFF[m.difficulty]} · ${m.points}P</small></span></button>`).join('')}</div><button class="btn ghost block mt16" data-close>취소</button>`);
      sh.el.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (!b) return; const m = me.missions.find(x => x.id === b.dataset.pick); sh.close(); run({ pm_id: m.id, request_id: rid }, `미션 #${m.slot} 에 <b class="gold">${esc(j.name)}</b> 능력을 사용합니다.`); });
      return;
    }
    run({ request_id: rid }, `<b class="gold">${esc(j.name)}</b> 능력을 사용합니다.`);
  };

  async function run(params, html) {
    const j = S.state.me.job;
    const ok = await S.confirm({ head: 'ABILITY', title: j.name, html: `<p>${html}</p><p class="small mute mt8">1회만 사용할 수 있으며 취소할 수 없습니다.</p>`, ok: '사용' });
    if (!ok) return;
    try {
      const r = await S.api('use_skill', params);
      S.sound.play('unlock'); S.vibrate(40);
      await S.alert({ head: 'ABILITY ACTIVATED', title: j.name, html: `<p class="gold" style="font-size:17px;font-weight:700">${esc(r.result)}</p><p class="small mute mt8">이 결과는 본인만 볼 수 있으며, 능력 기록은 최종 공개 때 모두에게 공개됩니다.</p>` });
      S.refresh();
    } catch (e) { S.fail(e); }
  }
})(window.S9 = window.S9 || {});
