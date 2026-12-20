/* ============================================================================
 * SECRET 9 — 비밀 미션 (js/mission.js)
 * 기밀문서 미션 카드, 잠금 해제(개봉), 성공 보고(사진·목격자 선택), 미션 교체.
 * 점수는 서버 판정 후에만 확정된다 — 여기서는 "임시 제출"만 한다.
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);
  const pad = (n) => String(n).padStart(2, '0');
  const redacted = '<span class="redact" style="width:92%"></span><span class="redact" style="width:74%"></span><span class="redact" style="width:55%"></span>';

  /** 미션 카드 한 장 (본인 미션만 렌더링된다) */
  S.missionCard = (pm, st) => {
    const me = st.me;
    const opening = S.justOpened === pm.id;
    const locked = pm.status === 'ASSIGNED' && !opening;
    const done = pm.status === 'SUBMITTED' || pm.status === 'APPROVED';
    const dead = ['REPLACED', 'EXPIRED', 'REJECTED'].includes(pm.status);
    const [label, color] = S.MSTATUS[pm.status] || [pm.status, 'mute'];
    const tg = pm.needs_target && me.target ? `AGENT ${esc(me.target.agent_code)} · ${esc(me.target.nickname)}` : (pm.needs_target ? '지정 타깃' : '제한 없음');
    const canReplace = me.swaps_left > 0 && !pm.double && !pm.ghost && st.room.status === 'ACTIVE';
    const rep = pm.report;
    return `<article class="mcard ${locked ? 'locked' : ''} ${done ? 'done' : ''} ${dead ? 'dead' : ''} ${opening ? 'unlocking' : ''}" data-pm="${esc(pm.id)}">
      <div class="mh"><span class="no">CLASSIFIED MISSION #${pad(pm.slot)}</span><span class="status ${color}">${esc(label)}</span></div>
      ${locked || opening ? `<button class="lock-layer" data-act="open-mission" data-id="${esc(pm.id)}" aria-label="미션 ${pm.slot} 기밀문서 개봉">${S.icon.lock}<b>TOP SECRET</b><span class="small">탭하여 기밀문서 개봉</span></button>` : ''}
      <div class="mb">
        <dl class="meta"><dt>난이도</dt><dd>${S.stars(pm.difficulty)} ${S.DIFF[pm.difficulty]}</dd><dt>보상</dt><dd>${pm.points} P${pm.double ? ' <b class="gold">×2</b>' : ''}</dd><dt>TARGET</dt><dd>${tg}</dd></dl>
        ${locked ? redacted : `<p class="order">${esc(pm.content)}</p>
          ${pm.word ? `<p class="small">지정 단어 <span class="word">${esc(pm.word)}</span></p>` : ''}
          ${pm.consent ? '<p class="consent">⚠ 신체 접촉 미션 — 반드시 상대의 동의를 먼저 구하세요. 거절하면 다른 방법을 찾으세요.</p>' : ''}
          <div class="tags mt8">${pm.double ? '<span class="chip gold">더블 요원 ×2</span>' : ''}${pm.ghost ? '<span class="chip gold">유령 위장</span>' : ''}</div>`}
        ${rep ? `<details class="fold"><summary>내 보고서 · ${S.fmtTime(rep.submitted_at)} 제출</summary><dl class="kv small" style="padding-bottom:10px"><dt>수행 내용</dt><dd>${S.nl2br(rep.content)}</dd><dt>수행 시각</dt><dd>${S.fmtDT(rep.performed_at)}</dd>
          ${rep.related && rep.related.length ? `<dt>관련</dt><dd>${rep.related.map(id => S.agentLabel(st, id)).join(', ')}</dd>` : ''}${rep.witness ? `<dt>목격자</dt><dd>${S.agentLabel(st, rep.witness)}</dd>` : ''}${rep.has_photo ? `<dt>사진</dt><dd><button class="btn sm ghost" data-act="view-photo" data-id="${esc(pm.id)}">${S.icon.photo} 보기</button></dd>` : ''}</dl></details>` : ''}
      </div>
      ${pm.status === 'IN_PROGRESS' && st.room.status === 'ACTIVE' ? `<div class="mf"><button class="btn pri" data-act="report" data-id="${esc(pm.id)}">${S.icon.check} 미션 성공 보고</button><button class="btn" data-act="replace" data-id="${esc(pm.id)}" ${canReplace ? '' : 'disabled'}>${S.icon.swap} 미션 교체 (${me.swaps_left})</button></div>` : ''}
      ${done ? `<div class="wm">${pm.status === 'APPROVED' ? 'APPROVED' : 'REPORTED'}</div>` : ''}${pm.status === 'REJECTED' ? '<div class="wm">REJECTED</div>' : ''}
    </article>`;
  };

  /** MISSION 탭 */
  S.screens.mission = (st) => {
    const me = st.me;
    const cur = me.missions.filter(m => m.status !== 'REPLACED');
    const old = me.missions.filter(m => m.status === 'REPLACED');
    const emHist = me.emergency_history || [];
    return `<div class="wrap"><div class="sec-title"><h2>CLASSIFIED MISSIONS</h2><span class="chip">교체권 ${me.swaps_left}</span></div>
      ${me.emergency ? S.emergency.card(me.emergency, st) : ''}
      ${cur.map(m => S.missionCard(m, st)).join('')}
      <p class="tiny mute center">성공 보고는 임시 제출입니다. 게임 종료 후 판정에서 점수가 확정됩니다.<br>보고 내용은 관리자 판정과 최종 공개에만 쓰입니다.</p>
      ${old.length || emHist.length ? `<details class="fold mt16"><summary>지난 기록 (${old.length + emHist.length})</summary>
        ${old.map(m => `<div class="li mb12"><span class="mono mute">#${pad(m.slot)}</span><div class="t"><b>${esc(m.content)}</b><small>교체됨 · ${S.fmtTime(m.replaced_at)}</small></div></div>`).join('')}
        ${emHist.map(e => `<div class="li mb12"><span class="mono amber">U${e.seq}</span><div class="t"><b>${esc(e.content)}</b><small>${esc(S.EMSTATUS[e.status] || e.status)}</small></div></div>`).join('')}</details>` : ''}
    </div>`;
  };

  /* ---------------- 동작 ---------------- */
  Object.assign(S.acts, {
    /** 기밀문서 개봉: 잠금 해제 연출 → 서버에 개봉 기록 */
    'open-mission': (el) => S.busy(el, async () => {
      const card = el.closest('.mcard'); const id = el.dataset.id;
      S.sound.play('unlock'); S.vibrate(30);
      if (card && S.prefs.anim) { card.classList.add('unlocking'); }
      try {
        await S.api('open_mission', { pm_id: id });
        S.justOpened = id; await S.refresh(); S.render(true);
        setTimeout(() => { if (S.justOpened === id) S.justOpened = null; }, 1500);
        S.sound.play('open');
      } catch (e) { if (card) card.classList.remove('unlocking'); S.fail(e); }
    }),
    report: (el) => S.openReport(el.dataset.id),
    replace: async (el) => {
      const me = S.state.me; const pm = me.missions.find(m => m.id === el.dataset.id); if (!pm) return;
      const ok = await S.confirm({ head: 'MISSION SWAP', title: '미션 교체', html: `<p>교체권 1개를 사용합니다 (남은 교체권 ${me.swaps_left}개).</p><p class="mt8">현재 미션은 폐기되고 <b>같은 난이도(${S.DIFF[pm.difficulty]})</b>의 새 기밀문서가 지급됩니다. 이전에 받은 미션은 다시 나오지 않으며, 되돌릴 수 없습니다.</p>`, ok: '교체' });
      if (!ok) return;
      S.busy(el, async () => {
        try { const r = await S.api('replace_mission', { pm_id: pm.id }); S.sound.play('open'); S.toast('새 기밀문서가 도착했습니다.', 'ok'); await S.refresh(); if (r.pm_id) { S.render(true); } }
        catch (e) { S.fail(e); }
      });
    },
    'view-photo': async (el) => {
      try { const r = await S.api('photo', { pm_id: el.dataset.id }); if (!r.photo) { S.toast('사진이 없습니다.'); return; } S.sheet(`<h2>첨부 사진</h2><img class="photo-prev" alt="미션 보고 사진" src="${esc(r.photo)}"><button class="btn block mt12" data-close>닫기</button>`); }
      catch (e) { S.fail(e); }
    },
  });

  /** 성공 보고 시트 */
  S.openReport = (pmId) => {
    const st = S.state, me = st.me; const pm = me.missions.find(m => m.id === pmId); if (!pm) return;
    const others = st.roster.filter(p => p.id !== me.id);
    const d = new Date(S.now()); const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const sh = S.sheet(`<div class="mono tiny gold">MISSION REPORT · #${pad(pm.slot)}</div><h2 class="mt8">미션 성공 보고</h2><p class="small mute">${esc(pm.content)}</p>
      <form data-form="report" data-id="${esc(pm.id)}" autocomplete="off">
        <label class="f" for="rp-c">수행 내용 <b class="red">*</b></label><textarea id="rp-c" class="inp" name="content" maxlength="500" required placeholder="언제, 누구에게, 어떻게 수행했는지 구체적으로 적어 주세요."></textarea>
        <label class="f" for="rp-t">수행 시각</label><input id="rp-t" class="inp" type="time" name="time" value="${hhmm}">
        <label class="f">관련 참가자 (선택)</label><div class="tags">${others.map(p => `<label class="chip" style="min-height:40px;cursor:pointer"><input type="checkbox" class="sr" name="related" value="${esc(p.id)}">${p.agent_code ? 'AGENT ' + esc(p.agent_code) + ' · ' : ''}${esc(p.nickname)}</label>`).join('')}</div>
        <label class="f" for="rp-w">목격자 (선택)</label><select id="rp-w" class="inp" name="witness"><option value="">없음</option>${others.map(p => `<option value="${esc(p.id)}">${p.agent_code ? 'AGENT ' + esc(p.agent_code) + ' · ' : ''}${esc(p.nickname)}</option>`).join('')}</select>
        <label class="f" for="rp-p">증거 사진 (선택)</label><input id="rp-p" class="inp" type="file" accept="image/*" name="photo"><img class="photo-prev hidden" alt="첨부 사진 미리보기">
        <p class="hint">사진은 필수가 아닙니다. 업로드에 실패하면 텍스트만 제출할 수 있습니다.</p>
        <div class="err" data-err></div>
        <button class="btn pri block mt16">${S.icon.check} 보고 제출 (임시)</button>
      </form>`);
    const f = sh.el.querySelector('form'); f._close = sh.close; f._photo = null;
    f.addEventListener('change', async (e) => {
      if (e.target.name === 'related') e.target.parentElement.classList.toggle('acc', e.target.checked);
      if (e.target.name === 'photo') {
        const file = e.target.files && e.target.files[0]; const img = f.querySelector('.photo-prev'); f._photo = null; img.classList.add('hidden');
        if (!file) return;
        try {
          f._photo = await S.compressImage(file, S.mode === 'offline' ? 800 : 1280, S.mode === 'offline' ? 150000 : 380000);
          img.src = f._photo; img.classList.remove('hidden');
        } catch (err) { S.toast(err.message + ' 사진 없이 제출할 수 있습니다.', 'err'); e.target.value = ''; }
      }
    });
  };
  S.forms.report = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    const now = new Date(S.now()); const [h, m] = (f.elements.time.value || '').split(':').map(Number);
    let performed = S.now();
    if (!isNaN(h)) { const d = new Date(now); d.setHours(h, m || 0, 0, 0); if (d.getTime() > now.getTime() + 60000) d.setDate(d.getDate() - 1); performed = d.getTime(); }
    const body = {
      pm_id: f.dataset.id, content: f.elements.content.value, performed_at: performed,
      related: Array.from(f.querySelectorAll('input[name=related]:checked')).map(x => x.value),
      witness: f.elements.witness.value || null, photo: f._photo || undefined,
    };
    const submit = async (b) => { await S.api('report_mission', b); };
    try { await submit(body); }
    catch (e) {
      if (body.photo && (e.code === 'NET' || e.code === 'QUOTA' || e.code === 'SERVER' || /사진/.test(e.message))) {
        const again = await S.confirm({ head: 'UPLOAD FAILED', title: '사진 업로드 실패', html: `<p>${esc(e.message)}</p><p class="mt8">사진 없이 텍스트만 제출할까요? (취소하면 다시 시도할 수 있습니다)</p>`, ok: '텍스트만 제출' });
        if (!again) { err.textContent = '제출되지 않았습니다. 다시 시도하세요.'; return; }
        try { delete body.photo; await submit(body); } catch (e2) { err.textContent = e2.message; S.fail(e2); return; }
      } else { err.textContent = e.message; S.fail(e); return; }
    }
    f._close(); S.sound.play('success'); S.vibrate(40);
    S.toast('보고 완료 — 게임 종료 후 판정으로 확정됩니다.', 'ok');
    S.refresh();
  });
})(window.S9 = window.S9 || {});
