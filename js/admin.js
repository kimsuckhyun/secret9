/* ============================================================================
 * SECRET 9 — 관리자 통제실 (js/admin.js)
 * 참가 관리 · 작전 개시/종료 · 시간 조정 · 돌발 미션 발령 · 미션 DB 편집 ·
 * 판정(미션/돌발/저격) · 결과 확정 · 내보내기 · 초기화(비밀번호 재인증).
 *
 * 권한은 서버가 판단한다. 관리자가 게임에 참여 중이면(admin_plays) 진행 중에는
 * 서버가 비밀 정보 자체를 내려주지 않으므로 화면에서 숨기는 것이 아니다.
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);
  const PHASE = { LOBBY: '참가 모집', READY: '참가 마감 · 시작 대기', ACTIVE: '작전 진행 중', REVIEW: '종료 · 판정', FINISHED: '결과 공개' };
  S.adminTab = S.adminTab || 'missions';

  /** 관리자 로그인 */
  S.screens.adminLogin = (st) => `<div class="wrap" style="padding-top:6vh"><div class="center">${S.radar(3, 'sm')}<div class="mono tiny mute mt16">RESTRICTED AREA</div><h2 class="mt8">관리자 통제실</h2><p class="mute small mt8">${esc(st.room.name)} · <span class="mono acc">${esc(st.room.code)}</span></p></div>
    <form data-form="admin-login" class="panel corner mt24"><label class="f" for="al-pw">관리자 비밀번호</label><input id="al-pw" class="inp" type="password" name="pw" required autocomplete="current-password" autofocus>
    <div class="err" data-err></div><button class="btn pri block mt16">${S.icon.unlock} 인증</button></form>
    <button class="btn ghost block mt12" data-act="go-play">요원 화면으로</button></div>`;
  S.forms['admin-login'] = (f) => S.busy(f.querySelector('button'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    try { const r = await S.api('admin_login', { password: f.elements.pw.value }); S.sess.admin = r.admin; S.saveSess(); S.sound.play('unlock'); S.state = null; await S.refresh(); }
    catch (e) { err.textContent = e.message; S.fail(e); }
  });

  const pl = (st, id) => (st.admin.players || []).find(p => p.id === id) || st.roster.find(p => p.id === id) || null;
  const lbl = (st, id) => { const p = pl(st, id); return p ? `${p.agent_code ? 'AGENT ' + esc(p.agent_code) + ' · ' : ''}${esc(p.nickname)}` : '?'; };
  const stat = (k, v, cls, sub) => `<div class="stat ${cls || ''}"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="tiny mute mt8">${sub}</div>` : ''}</div>`;

  /* ======================= 통제실 화면 ======================= */
  S.screens.admin = (st) => {
    const R = st.room, A = st.admin, s = R.status, set = R.settings;
    const restricted = !A.full;
    let body = '';
    if (s === 'LOBBY' || s === 'READY') body = lobbyPart(st);
    else if (s === 'ACTIVE') body = activePart(st);
    else if (s === 'REVIEW') body = reviewPart(st);
    else body = finishedPart(st);
    return `<div class="wrap">
      <div class="panel hl corner fade-up"><div class="ops-head"><span class="phase ${s}">${s}</span><div style="flex:1;min-width:150px"><b>${esc(R.name)}</b><div class="tiny mute">${PHASE[s]} · <span class="mono acc">${esc(R.code)}</span> · ${S.mode === 'live' ? '실시간' : '오프라인'}</div></div>
        ${s === 'ACTIVE' ? `<div style="text-align:right"><div class="mono tiny mute">REMAINING</div>${S.clock(R.ends_at)}</div>${S.radar(st.roster.length, 'xs')}` : ''}</div>
        <div class="mono tiny mute mt8">SECURE OPS CONSOLE · ${A.full ? 'CLEARANCE: FULL' : 'CLEARANCE: RESTRICTED'} · ${st.roster.length} AGENTS</div>
        ${restricted ? `<p class="small mt12" style="color:#ffd27d">${S.icon.eye.replace('<svg', '<svg width="16" height="16" style="vertical-align:-3px"')} 관리자 참여 모드 — 진행 중에는 다른 참가자의 미션·직업·타깃·저격 내용이 서버에서 차단됩니다. 판정은 게임 종료 후 가능합니다.</p>` : ''}
        <button class="btn sm ghost mt12" data-act="go-play">${S.icon.users} ${S.mode === 'offline' ? '요원 선택 화면' : '내 요원 화면'}</button></div>
      ${body}
      <div class="panel mt16"><h3>관리</h3><div class="btn-row">
        ${A.full ? `<button class="btn" data-act="adm-export">${S.icon.download} 데이터 내보내기</button>` : ''}
        ${st.results ? `<button class="btn" data-act="adm-csv">${S.icon.download} 순위 CSV</button>` : ''}
        <button class="btn danger" data-act="adm-reset">${S.icon.refresh} 게임 초기화</button></div>
        <p class="tiny mute mt8">초기화하면 참가자는 유지되고 미션·저격·점수 기록이 모두 삭제됩니다. 비밀번호 재인증이 필요합니다.</p></div>
    </div>`;
  };
  S.after.admin = (root) => S.drawQR(root);

  /* ---------- 모집 · 시작 전 ---------- */
  function lobbyPart(st) {
    const R = st.room, A = st.admin, set = R.settings, n = st.roster.length, ready = st.roster.filter(p => p.ready).length;
    const pool = A.missions_pool || [];
    const cnt = (d) => pool.filter(m => m.difficulty === d && m.active).length;
    const canLock = R.status === 'LOBBY' && n >= 4 && ready === n;
    return `<div class="ops-grid mt12">
      <div class="panel fade-up d1"><h3>참가 안내</h3>${S.joinBlock(st)}</div>
      <div class="panel fade-up d1"><div class="between"><h3 style="margin:0">참가자 ${n} / ${set.max_players}</h3><span class="mono small">준비 ${ready}</span></div><div class="bar mt8"><i style="width:${n / set.max_players * 100}%"></i></div>
        <div class="list mt12">${st.roster.map(p => `<div class="li">${S.avatar(p.avatar)}<div class="t"><b>${esc(p.nickname)}</b><small>${p.is_admin ? '관리자 · ' : ''}${S.mode === 'live' ? (p.online ? '접속 중' : '오프라인') : '등록'}</small></div><span class="chip ${p.ready ? 'acc' : ''}">${p.ready ? 'READY' : '대기'}</span><button class="icon-btn" data-act="adm-kick" data-id="${esc(p.id)}" data-nick="${esc(p.nickname)}" aria-label="${esc(p.nickname)} 내보내기">${S.icon.close}</button></div>`).join('') || '<p class="empty">아직 참가자가 없습니다.</p>'}</div></div>
    </div>
    <div class="panel mt12 fade-up d2"><h3>작전 진행</h3>
      ${R.status === 'LOBBY' ? `<button class="btn pri block" data-act="adm-lock" ${canLock ? '' : 'disabled'}>${S.icon.lock} 참가 마감</button><p class="tiny mute mt8">${n < 4 ? `최소 4명 필요 (현재 ${n}명)` : ready < n ? `준비하지 않은 요원 ${n - ready}명` : '전원 준비 완료 — 마감 후 시작할 수 있습니다.'}</p>`
        : `<div class="btn-row"><button class="btn" data-act="adm-unlock">모집 재개</button><button class="btn pri" data-act="adm-start" style="flex:2 1 200px">${S.icon.play} 작전 개시</button></div><p class="tiny mute mt8">개시하면 요원 코드·타깃·미션·직업이 배정되고, 이후 참가자 추가·제거가 불가능합니다.</p>`}
    </div>
    <div class="panel mt12 fade-up d3"><div class="between"><h3 style="margin:0">작전 설정</h3><button class="btn sm" data-act="adm-settings">${S.icon.edit} 변경</button></div>
      <div class="tags mt12"><span class="chip">최대 ${set.max_players}명</span><span class="chip">${set.end_at ? '종료 ' + S.fmtDT(set.end_at) : set.duration_min + '분'}</span><span class="chip">미션 ${set.mission_count}개</span><span class="chip">저격 ${set.snipes}</span><span class="chip">교체 ${set.swaps}</span>
      <span class="chip ${set.emergency_on ? 'amber' : ''}">돌발 ${set.emergency_on ? set.emergency_count + '회 · ' + (set.emergency_auto ? '자동' : '수동') : 'OFF'}</span><span class="chip ${set.jobs_on ? 'gold' : ''}">직업 ${set.jobs_on ? 'ON' : 'OFF'}</span><span class="chip">관리자 ${set.admin_plays ? '참여' : '진행 전용'}</span>
      ${['food', 'song', 'photo', 'touch'].map(k => `<span class="chip ${set.ctx[k] ? '' : 'red'}">${{ food: '음식', song: '노래', photo: '사진', touch: '신체접촉' }[k]} ${set.ctx[k] ? '가능' : '불가'}</span>`).join('')}</div></div>
    <div class="panel mt12 fade-up d4"><div class="between"><h3 style="margin:0">미션 DB</h3><button class="btn sm" data-act="adm-m-new">${S.icon.plus} 미션 추가</button></div>
      <div class="grid3 mt12">${stat('쉬움 100P', cnt(1))}${stat('보통 200P', cnt(2))}${stat('어려움 300P', cnt(3))}</div>
      <p class="tiny mute mt8">현재 인원(${n}명)·현장 상황에 맞지 않는 미션은 시작 시 자동으로 제외됩니다. 게임 시작 전까지만 편집할 수 있습니다.</p>
      ${[1, 2, 3].map(d => `<details class="fold"><summary>${S.DIFF[d]} · ${pool.filter(m => m.difficulty === d).length}개</summary><div class="list" style="padding-bottom:10px">${pool.filter(m => m.difficulty === d).map(m => `<button class="li btnlike" data-act="adm-m-edit" data-id="${esc(m.id)}" style="${m.active ? '' : 'opacity:.45'}"><span class="mono tiny gold">${esc(m.code)}</span><span class="t"><b style="white-space:normal;font-weight:500">${esc(m.content)}</b><small>${m.needs_target ? '타깃 · ' : ''}${m.min_people > 1 ? m.min_people + '명 필요 · ' : ''}${m.tags.map(t => ({ food: '음식', song: '노래', photo: '사진', touch: '접촉' }[t])).join(' · ')}${m.active ? '' : ' · 사용 안 함'}</small></span></button>`).join('')}</div></details>`).join('')}
    </div>`;
  }

  /* ---------- 진행 중 ---------- */
  function activePart(st) {
    const A = st.admin, x = A.stats, R = st.room, set = R.settings;
    const pend = (A.players || []).flatMap(p => p.missions.filter(m => m.status === 'SUBMITTED').map(m => ({ p, m })));
    const nextEm = (A.emergencies || []).find(e => e.status === 'SCHEDULED');
    return `<div class="grid2 mt12 fade-up d1">
        ${stat('접속 / 참가', `${x.online}<small> / ${x.players}</small>`, 'acc')}
        ${stat('미션 보고', `${x.missions_reported}<small> / ${x.missions_total}</small>`, '', `미개봉 ${x.missions_unopened} · 진행 ${x.missions_in_progress}`)}
        ${stat('완료율', `${Math.round(x.completion_rate * 100)}<small>%</small>`, 'gold', `<div class="bar"><i style="width:${x.completion_rate * 100}%"></i></div>`)}
        ${stat('저격 · 능력', `${x.snipes_total}<small> · ${x.skills_used}</small>`, 'red', '저격 수 · 능력 사용 수')}
        ${stat('돌발 미션', `${st.emergency_used}<small> / ${st.emergency_total}</small>`, '', x.emergency ? `#${x.emergency.seq} 보고 ${x.emergency.submitted}/${x.emergency.participants} · ${S.fmtLeft(x.emergency.ends_at - S.now())} 남음` : (nextEm && nextEm.scheduled_at ? `다음 자동 ${S.fmtTime(nextEm.scheduled_at)}` : ''))}
        ${stat('종료 예정', S.fmtTime(R.ends_at), '', S.fmtDT(R.ends_at))}
      </div>
      <div class="panel mt12 fade-up d2"><h3>작전 통제</h3>
        <button class="btn amber block" data-act="adm-emergency" ${set.emergency_on && !st.emergency && st.emergency_used < st.emergency_total ? '' : 'disabled'}>${S.icon.siren} 돌발 미션 발령</button>
        <div class="btn-row mt12"><button class="btn" data-act="adm-extend" data-m="10">+10분</button><button class="btn" data-act="adm-extend" data-m="30">+30분</button><button class="btn" data-act="adm-extend" data-m="-10">−10분</button></div>
        <button class="btn danger block mt12" data-act="adm-end">${S.icon.alert} 작전 즉시 종료</button></div>
      ${A.full ? `<div class="panel mt12 fade-up d3"><div class="between"><h3 style="margin:0">판정 대기 보고 ${pend.length}</h3>${pend.length ? '<span class="tiny mute">진행 중 판정 가능 (진행 전용 관리자)</span>' : ''}</div>
          <div class="mt12">${pend.map(({ p, m }) => judgeMission(st, p, m)).join('') || '<p class="empty">대기 중인 보고가 없습니다.</p>'}</div></div>
        ${playersTable(st)}${emergencyTable(st)}` : ''}`;
  }

  function judgeMission(st, p, m) {
    const r = m.report || {};
    return `<div class="judge ${m.status === 'APPROVED' ? 'ok' : m.status === 'REJECTED' ? 'no' : ''}"><div class="between"><b>${lbl(st, p.id)}</b><span class="chip ${S.MSTATUS[m.status][1]}">${S.MSTATUS[m.status][0]}</span></div>
      <div class="q"><span class="mono tiny gold">#${m.slot} · ${S.stars(m.difficulty)} · ${m.points}P${m.double ? ' ×2' : ''}</span><br><b>${esc(m.content)}</b>${m.word ? ` <span class="chip gold">${esc(m.word)}</span>` : ''}</div>
      ${m.report ? `<dl class="kv small"><dt>보고</dt><dd>${S.nl2br(r.content)}</dd><dt>수행</dt><dd>${S.fmtDT(r.performed_at)} (제출 ${S.fmtTime(r.submitted_at)})</dd>${r.related && r.related.length ? `<dt>관련</dt><dd>${r.related.map(id => lbl(st, id)).join(', ')}</dd>` : ''}${r.witness ? `<dt>목격자</dt><dd>${lbl(st, r.witness)}</dd>` : ''}</dl>` : ''}
      <div class="btn-row mt8">${r.has_photo ? `<button class="btn sm ghost" data-act="adm-photo" data-id="${esc(m.id)}">${S.icon.photo} 사진</button>` : ''}<button class="btn sm ${m.status === 'APPROVED' ? 'pri' : ''}" data-act="judge-m" data-id="${esc(m.id)}" data-v="1">승인</button><button class="btn sm ${m.status === 'REJECTED' ? 'danger solid' : 'danger'}" data-act="judge-m" data-id="${esc(m.id)}" data-v="0">반려</button></div></div>`;
  }

  const SHORT = { ASSIGNED: '미개봉', IN_PROGRESS: '진행', SUBMITTED: '보고', APPROVED: '승인', REJECTED: '반려', EXPOSED: '발각', REPLACED: '교체', EXPIRED: '만료' };
  /** 요원 현황 (진행 전용 관리자만 — 서버가 full 일 때만 players 를 내려줌) */
  function playersTable(st) {
    const P = st.admin.players || [];
    return `<div class="panel mt12"><h3>요원 현황 (관리자 전용)</h3><div class="list">
      ${P.map(p => `<div class="li" style="align-items:flex-start">${S.avatar(p.avatar)}<div class="t"><b><span class="mono acc">${esc(p.agent_code || '-')}</span> ${esc(p.nickname)} <i class="dot ${p.online ? 'on' : ''}" style="display:inline-block;vertical-align:middle"></i></b>
        <small>${p.job ? esc(p.job.name) + (p.job_uses_left ? ' (미사용)' : ' (사용)') : '직업 없음'} · 타깃 <span class="mono">${p.target_id ? esc((pl(st, p.target_id) || {}).agent_code || '') : '-'}</span> · 저격 ${p.snipes_left} · 교체 ${p.swaps_left}</small>
        <div class="tags mt8">${p.missions.filter(m => m.status !== 'REPLACED').map(m => `<span class="chip ${S.MSTATUS[m.status][1]}" title="${esc(m.content)}">#${m.slot} ${SHORT[m.status] || esc(m.status)}${m.double ? ' ×2' : ''}${m.nullified ? ' ☠' : ''}</span>`).join('')}</div></div></div>`).join('')}
      </div></div>`;
  }
  function emergencyTable(st) {
    const E = st.admin.emergencies || []; if (!E.length) return '';
    return `<div class="panel mt12"><h3>돌발 미션 일정</h3><div class="list">${E.map(e => `<div class="li"><span class="mono amber">#${e.seq}</span><div class="t"><b>${{ SCHEDULED: '대기', ACTIVE: '진행 중', CLOSED: '종료', CANCELLED: '취소' }[e.status] || e.status}</b><small>${e.started_at ? '발령 ' + S.fmtTime(e.started_at) + ' · 보고 ' + e.participants.filter(x => x.status !== 'IN_PROGRESS' && x.status !== 'EXPIRED').length + '/' + e.participants.length : (e.scheduled_at ? '자동 발령 예정 ' + S.fmtTime(e.scheduled_at) : '수동 발령')}</small></div></div>`).join('')}</div></div>`;
  }

  /* ---------- 판정 ---------- */
  function reviewPart(st) {
    const A = st.admin, pd = A.stats.pending, P = A.players || [];
    const tab = S.adminTab;
    const tabs = [['missions', `미션 보고 ${pd.missions}`], ['emerg', `돌발 보고 ${pd.emergencies}`], ['snipes', `저격 판정 ${pd.snipes}`]];
    let body = '';
    if (tab === 'missions') {
      const list = P.flatMap(p => p.missions.filter(m => ['SUBMITTED', 'APPROVED', 'REJECTED'].includes(m.status)).map(m => ({ p, m }))).sort((a, b) => (a.m.status === 'SUBMITTED' ? 0 : 1) - (b.m.status === 'SUBMITTED' ? 0 : 1));
      body = list.map(({ p, m }) => judgeMission(st, p, m)).join('') || '<p class="empty">제출된 미션 보고가 없습니다.</p>';
    } else if (tab === 'emerg') {
      const list = (A.emergencies || []).flatMap(e => e.participants.filter(x => ['SUBMITTED', 'APPROVED', 'REJECTED'].includes(x.status)).map(x => Object.assign({ seq: e.seq }, x)));
      body = list.map(x => `<div class="judge ${x.status === 'APPROVED' ? 'ok' : x.status === 'REJECTED' ? 'no' : ''}"><div class="between"><b>${lbl(st, x.player_id)}</b><span class="chip amber">#${x.seq} · ${esc(S.EMSTATUS[x.status])}</span></div>
        <div class="q"><b>${esc(x.content)}</b></div><p class="small">보고: ${esc(x.report && x.report.content)}</p>
        <div class="btn-row mt8"><button class="btn sm ${x.status === 'APPROVED' ? 'pri' : ''}" data-act="judge-e" data-id="${esc(x.id)}" data-v="1">승인 +${x.reward}</button><button class="btn sm ${x.status === 'REJECTED' ? 'danger solid' : 'danger'}" data-act="judge-e" data-id="${esc(x.id)}" data-v="0">반려</button></div></div>`).join('') || '<p class="empty">제출된 돌발 미션 보고가 없습니다.</p>';
    } else {
      const sn = A.snipes || [];
      body = sn.map(s => {
        const t = P.find(p => p.id === s.target_id);
        const valid = t ? t.missions.filter(m => m.assigned_at <= s.created_at && (!m.replaced_at || m.replaced_at > s.created_at)) : [];
        const taken = (mid) => sn.some(o => o.id !== s.id && o.matched_pm_id === mid && o.created_at < s.created_at);
        return `<div class="judge ${s.judged ? (s.matched_pm_id ? 'ok' : 'no') : ''}"><div class="between"><b>${lbl(st, s.sniper_id)} → <span class="red">${lbl(st, s.target_id)}</span></b><span class="mono tiny mute">${S.fmtTime(s.created_at)}</span></div>
          <dl class="kv small mt8"><dt>예상 미션</dt><dd><b>${esc(s.guess)}</b></dd><dt>의심 행동</dt><dd>${esc(s.suspicious)}</dd>${s.evidence ? `<dt>근거</dt><dd>${esc(s.evidence)}</dd>` : ''}</dl>
          <p class="tiny mute mt8">저격 시점에 대상이 가지고 있던 미션 중 핵심 행동·조건이 일치하는 것을 고르세요.</p>
          <div class="opts">${valid.map(m => `<button class="btn sm ${s.matched_pm_id === m.id ? 'on' : ''}" data-act="judge-s" data-id="${esc(s.id)}" data-pm="${esc(m.id)}"><span class="mono gold">#${m.slot}</span> ${esc(m.content)}${m.word ? ` (${esc(m.word)})` : ''}${taken(m.id) ? ' <small class="amber">· 먼저 맞힌 저격 있음</small>' : ''}${m.status === 'REPLACED' ? ' <small class="mute">· 이후 교체됨</small>' : ''}</button>`).join('')}
            <button class="btn sm miss ${s.judged && !s.matched_pm_id ? 'on' : ''}" data-act="judge-s" data-id="${esc(s.id)}" data-pm="">✕ 일치하는 미션 없음 (실패 −100)</button></div></div>`;
      }).join('') || '<p class="empty">저격 기록이 없습니다.</p>';
    }
    const left = pd.missions + pd.emergencies + pd.snipes;
    return `<div class="panel mt12 fade-up d1"><h3>판정 진행</h3><div class="grid3">${stat('미션', pd.missions, pd.missions ? 'gold' : 'acc', '대기')}${stat('돌발', pd.emergencies, pd.emergencies ? 'gold' : 'acc', '대기')}${stat('저격', pd.snipes, pd.snipes ? 'gold' : 'acc', '대기')}</div>
        <div class="btn-row mt12"><button class="btn" data-act="adm-approve-all" ${pd.missions + pd.emergencies ? '' : 'disabled'}>남은 보고 모두 승인</button><button class="btn pri" data-act="adm-finalize" ${left ? 'disabled' : ''}>${S.icon.crown} 최종 결과 확정 · 공개</button></div>
        <p class="tiny mute mt8">${left ? '모든 보고와 저격을 판정하면 결과를 확정할 수 있습니다.' : '판정 완료 — 확정하면 모든 요원에게 결과가 공개됩니다.'} 방패·유령·암살·더블·도둑 효과는 확정 시 서버가 정해진 순서로 자동 계산합니다.</p></div>
      <div class="stage-steps mt12">${tabs.map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="adm-tab" data-t="${k}">${esc(l)}</button>`).join('')}</div>
      <div class="mt8">${body}</div>`;
  }

  function finishedPart(st) {
    const res = st.results; const top = res ? res.ranking.slice(0, 3) : [];
    return `<div class="panel mt12 fade-up d1 center"><div class="mono tiny gold">RESULTS PUBLISHED</div><h2 class="mt8">최종 결과가 공개되었습니다</h2>
      <div class="list mt16" style="text-align:left">${top.map(r => `<div class="li"><span class="mono gold" style="font-size:20px;width:28px">${r.rank}</span>${S.avatar(r.avatar)}<div class="t"><b>${esc(r.nickname)}</b><small class="mono">AGENT ${esc(r.agent_code)}</small></div><b class="mono">${r.total}</b></div>`).join('')}</div>
      <button class="btn pri block mt16" data-act="adm-show-results">${S.icon.play} 시상식 화면 열기</button></div>`;
  }

  /* ======================= 동작 ======================= */
  const call = async (op, params, okMsg) => { try { const r = await S.api(op, params); if (okMsg) S.toast(okMsg, 'ok'); await S.refresh(); return r; } catch (e) { S.fail(e); return null; } };
  Object.assign(S.acts, {
    'adm-tab': (el) => { S.adminTab = el.dataset.t; S.uiKey = 'adm-' + S.adminTab; S.render(true); },
    'adm-lock': (el) => S.busy(el, () => call('admin_lock', {}, '참가를 마감했습니다.')),
    'adm-unlock': (el) => S.busy(el, () => call('admin_unlock', {}, '참가 모집을 재개했습니다.')),
    'adm-kick': async (el) => { if (await S.confirm({ title: '참가자 내보내기', html: `<p><b>${esc(el.dataset.nick)}</b> 님을 작전에서 제외합니다.</p>`, ok: '내보내기', danger: true })) call('admin_kick', { player_id: el.dataset.id }, '제외했습니다.'); },
    'adm-start': async (el) => {
      if (!await S.confirm({ head: 'OPERATION START', title: '작전 개시', html: '<p>요원 코드 · 비밀 타깃 · 기본 미션 · 비밀 직업이 배정됩니다.</p><p class="mt8 small mute">시작 후에는 참가자 추가·제거와 미션 DB 편집이 불가능합니다.</p>', ok: '개시' })) return;
      S.busy(el, async () => { const r = await call('admin_start', {}); if (r) { S.sound.play('open'); S.toast('작전이 시작되었습니다.', 'ok'); } });
    },
    'adm-emergency': async (el) => {
      if (!await S.confirm({ head: 'EMERGENCY', title: '돌발 미션 발령', html: '<p>모든 요원에게 지금 긴급 지령을 보냅니다. (요원마다 다른 미션)</p>', ok: '발령', danger: true })) return;
      S.busy(el, async () => { const r = await call('admin_emergency', {}); if (r) { S.sound.play('alarm'); S.toast('긴급 지령을 발령했습니다.', 'ok'); } });
    },
    'adm-extend': (el) => S.busy(el, () => call('admin_extend', { minutes: +el.dataset.m }, `종료 시각을 ${+el.dataset.m > 0 ? '+' : ''}${el.dataset.m}분 조정했습니다.`)),
    'adm-end': async (el) => {
      if (!await S.confirm({ head: 'WARNING', title: '작전 즉시 종료', html: '<p>지금 작전을 종료하고 판정 단계로 넘어갑니다.</p><p class="mt8">이후 미션 보고 · 저격 · 능력 사용이 모두 마감되며 되돌릴 수 없습니다.</p>', ok: '종료', danger: true })) return;
      S.busy(el, () => call('admin_end', {}));
    },
    'judge-m': (el) => S.busy(el, () => call('admin_judge_mission', { pm_id: el.dataset.id, approve: el.dataset.v === '1' })),
    'judge-e': (el) => S.busy(el, () => call('admin_judge_emergency', { ep_id: el.dataset.id, approve: el.dataset.v === '1' })),
    'judge-s': (el) => S.busy(el, () => call('admin_judge_snipe', { snipe_id: el.dataset.id, matched_pm_id: el.dataset.pm || null })),
    'adm-approve-all': async (el) => { if (await S.confirm({ title: '남은 보고 모두 승인', html: '<p>판정하지 않은 미션·돌발 보고를 모두 승인합니다.</p>', ok: '승인' })) S.busy(el, () => call('admin_approve_all', {}, '남은 보고를 모두 승인했습니다.')); },
    'adm-finalize': async (el) => {
      if (!await S.confirm({ head: 'FINAL', title: '최종 결과 확정', html: '<p>점수를 계산하고 모든 요원에게 결과를 공개합니다.</p><p class="mt8 small mute">확정 후에는 판정을 바꿀 수 없습니다.</p>', ok: '확정 · 공개' })) return;
      S.busy(el, () => call('admin_finalize', {}));
    },
    'adm-show-results': () => S.go('play'),
    'adm-photo': async (el) => { try { const r = await S.api('photo', { pm_id: el.dataset.id }); if (!r.photo) return S.toast('사진이 없습니다.'); S.sheet(`<h2>보고 사진</h2><img class="photo-prev" alt="보고 사진" src="${esc(r.photo)}" style="max-height:70vh"><button class="btn block mt12" data-close>닫기</button>`); } catch (e) { S.fail(e); } },
    'adm-export': async () => {
      try {
        const r = await S.api('admin_export');
        const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' });
        download(blob, `secret9-${S.state.room.code}-${new Date().toISOString().slice(0, 10)}.json`);
      } catch (e) { S.fail(e); }
    },
    'adm-csv': () => {
      const res = S.state.results; if (!res) return;
      const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
      const rows = [['순위', '요원', '닉네임', '총점', '기본미션', '더블', '돌발', '저격', '도둑', '미션성공', '저격성공', '저격실패', '직업']]
        .concat(res.ranking.map(r => [r.rank, 'AGENT ' + r.agent_code, r.nickname, r.total, r.breakdown.mission, r.breakdown.double, r.breakdown.emergency, r.breakdown.snipe, r.breakdown.thief, r.success_count, r.snipe_hits, r.snipe_misses, r.job ? r.job.name : '']));
      download(new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' }), `secret9-${S.state.room.code}-ranking.csv`);
    },
    'adm-reset': async () => {
      if (!await S.confirm({ head: 'DANGER', title: '게임 초기화', html: '<p>모든 미션·저격·능력·점수 기록을 삭제하고 참가 모집 단계로 되돌립니다.</p><p class="mt8 red">되돌릴 수 없습니다.</p>', ok: '계속', danger: true })) return;
      const pw = await S.prompt({ head: 'RE-AUTHENTICATION', title: '관리자 비밀번호 재입력', type: 'password', ok: '초기화', danger: true });
      if (pw === null) return;
      const r = await call('admin_reset', { password: pw }); if (r) { S.toast('작전을 초기화했습니다.', 'ok'); try { Object.keys(sessionStorage).filter(k => k.startsWith('s9.reveal.')).forEach(k => sessionStorage.removeItem(k)); } catch (e) { } }
    },
    'adm-settings': () => openSettings(),
    'adm-m-new': () => openMission(null),
    'adm-m-edit': (el) => openMission((S.state.admin.missions_pool || []).find(m => m.id === el.dataset.id)),
  });
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); S.toast('파일을 저장했습니다.', 'ok');
  }

  /** 설정 변경 시트 (시작 전만) */
  function openSettings() {
    const set = S.state.room.settings, U = S.ui;
    const sh = S.sheet(`<h2>작전 설정 변경</h2><form data-form="adm-settings">
      ${U.stepper('max_players', '최대 참가 인원', set.max_players, Math.max(4, S.state.roster.length), 20)}
      ${U.stepper('duration_min', '진행 시간(분)', set.duration_min, 30, 2880)}
      ${U.stepper('mission_count', '1인당 미션 수', set.mission_count, 1, 6)}${U.stepper('snipes', '저격권', set.snipes, 0, 10)}${U.stepper('swaps', '교체권', set.swaps, 0, 5)}
      ${U.toggle('emergency_on', '돌발 미션', set.emergency_on)}${U.stepper('emergency_count', '돌발 횟수', set.emergency_count, 0, 10)}${U.toggle('emergency_auto', '돌발 자동 발동', set.emergency_auto)}
      ${U.toggle('jobs_on', '비밀 직업', set.jobs_on)}
      ${U.toggle('ctx_food', '음식·음료 있음', set.ctx.food)}${U.toggle('ctx_song', '노래 가능', set.ctx.song)}${U.toggle('ctx_photo', '사진 가능', set.ctx.photo)}${U.toggle('ctx_touch', '신체 접촉 미션 허용', set.ctx.touch)}
      <p class="hint">진행 시간 단위 조정은 ±1분입니다. 종료 시각 직접 지정은 해제됩니다. 관리자 참여 여부는 개설 후 바꿀 수 없습니다.</p>
      <div class="err" data-err></div><button class="btn pri block mt16">저장</button></form>`);
    sh.el.querySelector('form')._close = sh.close;
    sh.el.querySelectorAll('.stepper').forEach(st => { if (st.querySelector('input').name === 'duration_min') st.querySelectorAll('[data-act=step]').forEach(b => b.dataset.d = (+b.dataset.d) * 30); });
  }
  S.forms['adm-settings'] = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const v = (n) => f.elements[n].value, c = (n) => f.elements[n].checked;
    try {
      await S.api('admin_settings', { settings: { max_players: +v('max_players'), duration_min: +v('duration_min'), end_at: null, mission_count: +v('mission_count'), snipes: +v('snipes'), swaps: +v('swaps'), emergency_on: c('emergency_on'), emergency_count: +v('emergency_count'), emergency_auto: c('emergency_auto'), jobs_on: c('jobs_on'), ctx: { food: c('ctx_food'), song: c('ctx_song'), photo: c('ctx_photo'), touch: c('ctx_touch') } } });
      f._close(); S.toast('설정을 저장했습니다.', 'ok'); S.refresh();
    } catch (e) { f.querySelector('[data-err]').textContent = e.message; S.fail(e); }
  });

  /** 미션 추가/수정 시트 */
  function openMission(m) {
    const U = S.ui; const d = m || { difficulty: 1, content: '', needs_target: false, min_people: 1, tags: [], keyword: '', active: true };
    const tag = (k, l) => U.toggle('tag_' + k, l, d.tags.includes(k));
    const sh = S.sheet(`<h2>${m ? '미션 수정 · ' + esc(m.code) : '미션 추가'}</h2><form data-form="adm-mission" data-id="${m ? esc(m.id) : ''}">
      <label class="f" for="mm-c">미션 내용</label><textarea id="mm-c" class="inp" name="content" maxlength="120" required>${esc(d.content)}</textarea>
      <label class="f" for="mm-d">난이도</label><select id="mm-d" class="inp" name="difficulty">${[1, 2, 3].map(k => `<option value="${k}" ${d.difficulty === k ? 'selected' : ''}>${S.DIFF[k]} (${k * 100}P)</option>`).join('')}</select>
      <label class="f" for="mm-k">키워드 (탐정 능력에 표시)</label><input id="mm-k" class="inp" name="keyword" maxlength="20" value="${esc(d.keyword)}">
      ${U.toggle('needs_target', '지정 타깃 대상 미션', d.needs_target)}${U.stepper('min_people', '필요한 다른 참가자 수', d.min_people, 1, 19)}
      ${tag('food', '음식·음료 필요')}${tag('song', '노래 필요')}${tag('photo', '사진 촬영 필요')}${tag('touch', '신체 접촉 (상대 동의 필요)')}
      ${U.toggle('active', '이 미션 사용', d.active)}
      <p class="hint">음주 강요·위험 행동·사생활 침해 미션은 등록하지 마세요.</p>
      <div class="err" data-err></div><div class="btn-row mt16">${m ? '<button type="button" class="btn danger" data-del>삭제</button>' : ''}<button class="btn pri">저장</button></div></form>`);
    const f = sh.el.querySelector('form'); f._close = sh.close;
    const del = f.querySelector('[data-del]');
    if (del) del.addEventListener('click', async () => { if (!await S.confirm({ title: '미션 삭제', html: `<p>${esc(m.code)} 미션을 삭제합니다.</p>`, ok: '삭제', danger: true })) return; try { await S.api('admin_mission_delete', { id: m.id }); sh.close(); S.toast('삭제했습니다.', 'ok'); S.refresh(); } catch (e) { S.fail(e); } });
  }
  S.forms['adm-mission'] = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const tags = ['food', 'song', 'photo', 'touch'].filter(k => f.elements['tag_' + k].checked);
    try {
      await S.api('admin_mission_upsert', { mission: { id: f.dataset.id || undefined, content: f.elements.content.value, difficulty: +f.elements.difficulty.value, keyword: f.elements.keyword.value, needs_target: f.elements.needs_target.checked, min_people: +f.elements.min_people.value, tags, active: f.elements.active.checked } });
      f._close(); S.toast('미션을 저장했습니다.', 'ok'); S.refresh();
    } catch (e) { f.querySelector('[data-err]').textContent = e.message; S.fail(e); }
  });
})(window.S9 = window.S9 || {});
