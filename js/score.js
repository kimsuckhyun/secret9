/* ============================================================================
 * SECRET 9 — 최종 공개 · 시상식 (js/score.js)
 * 점수는 서버가 계산해 FINISHED 상태에서만 results 로 내려준다 (클라이언트는 표시만).
 * 예능식 연출: STEP 1 미션 공개 → 2 타깃 관계도 → 3 저격 기록 → 4 직업·능력 →
 *              5 순위 발표(하위→상위, 3위 이내 단상, 1위 불꽃놀이) → 6 특별상
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);
  const STEPS = [['missions', 'STEP 1 · 미션 공개'], ['chain', 'STEP 2 · 타깃 관계'], ['snipes', 'STEP 3 · 저격 기록'], ['jobs', 'STEP 4 · 직업·능력'], ['ranking', 'STEP 5 · 최종 순위'], ['awards', '특별상']];
  const FINAL = { SUCCESS: '수행 성공', REJECTED: '판정 반려', EXPOSED: '저격당함', NULLIFIED: '암살됨', EXPIRED: '미수행', REPLACED: '교체됨' };
  const SNIPE = { HIT: '저격 성공', MISS: '저격 실패', BLOCKED_SHIELD: '방패에 막힘', BLOCKED_GHOST: '유령에 막힘', DUPLICATE: '이미 발각된 미션' };

  /** 공개 진행 상태 (새로고침해도 이어서) */
  const RK = () => 's9.reveal.' + (S.state ? S.state.room.code + S.state.room.started_at : '');
  S.rv = null;
  function rv() {
    if (!S.rv || S.rv.k !== RK()) { let x = null; try { x = JSON.parse(sessionStorage.getItem(RK())); } catch (e) { } S.rv = Object.assign({ k: RK(), step: 0, idx: 0, fresh: -1 }, x || {}); }
    return S.rv;
  }
  function save() { try { sessionStorage.setItem(RK(), JSON.stringify({ step: S.rv.step, idx: S.rv.idx })); } catch (e) { } }
  function itemsOf(res, step) {
    switch (STEPS[step][0]) {
      case 'missions': return res.ranking.length;
      case 'chain': return 1;
      case 'snipes': return res.snipes.length;
      case 'jobs': return res.jobs.length;
      case 'ranking': return res.ranking.length;
      case 'awards': return res.awards.length;
    }
    return 0;
  }
  const who = (res, id) => res.ranking.find(r => r.player_id === id) || { nickname: '?', agent_code: '???', avatar: 'a1' };
  const tag = (k, txt) => `<span class="res-tag ${k}">${esc(txt || k)}</span>`;
  const pts = (n) => `<span class="pts ${n > 0 ? 'plus' : n < 0 ? 'minus' : 'mute'}">${n > 0 ? '+' : ''}${n}</span>`;
  const agentRow = (p, extra) => `<div class="who">${S.avatar(p.avatar, 'lg')}<div><div class="mono acc" style="font-size:20px;font-weight:700">AGENT ${esc(p.agent_code)}</div><div style="font-weight:700">${esc(p.nickname)}</div>${extra || ''}</div></div>`;

  /* ---------------- 단계별 화면 ---------------- */
  function stepMissions(res, n, fresh) {
    // 순위와 무관하게 요원 코드 순으로 공개
    const order = res.ranking.slice().sort((a, b) => String(a.agent_code).localeCompare(String(b.agent_code)));
    return order.slice(0, n).map((p, i) => {
      const ms = res.missions.filter(m => m.player_id === p.player_id && m.final !== 'REPLACED');
      return `<div class="rev-card ${i === fresh ? 'reveal-in' : ''}">${agentRow(p)}
        ${ms.map(m => `<div class="rev-line"><div><div class="mono tiny gold">#${m.slot} · ${S.stars(m.difficulty)}</div><b>${esc(m.content)}</b>${m.word ? ` <span class="chip gold">${esc(m.word)}</span>` : ''}
          <div class="tiny mt8">수행 결과: ${tag(m.final === 'SUCCESS' ? 'SUCCESS' : m.final, m.final)} &nbsp;발각 여부: ${m.exposed_by ? `<b class="red">EXPOSED</b> <span class="mute">by AGENT ${esc(who(res, m.exposed_by).agent_code)}</span>` : '<b class="acc">NOT EXPOSED</b>'}${m.double ? ' <span class="chip gold">×2</span>' : ''}</div>
          ${m.report ? `<div class="tiny mute mt8">보고: ${esc(m.report.content)}</div>` : ''}</div>${pts(m.points * (m.double && m.final === 'SUCCESS' ? 2 : 1))}</div>`).join('')}
      </div>`;
    }).join('');
  }

  /** STEP 2: 원형 네트워크 그래프 — 요원 코드 순으로 원 위에 배치, 타깃 방향 화살표 */
  function stepChain(res) {
    const R = res.ranking.slice().sort((a, b) => String(a.agent_code).localeCompare(String(b.agent_code)));
    const N = R.length, W = 400, C = 200, rad = N > 12 ? 158 : 150, nr = N > 12 ? 16 : 20;
    const pos = {}; R.forEach((p, i) => { const a = -Math.PI / 2 + 2 * Math.PI * i / N; pos[p.player_id] = [C + rad * Math.cos(a), C + rad * Math.sin(a), a]; });
    // 사슬 순서대로 화살표를 차례로 그린다
    const chain = res.chain && res.chain.length ? res.chain : R.map(r => r.player_id);
    let arrows = '';
    chain.forEach((id, k) => {
      const t = (R.find(r => r.player_id === id) || {}).target_id; if (!t || !pos[id] || !pos[t]) return;
      const [x1, y1] = pos[id], [x2, y2] = pos[t]; const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      const sx = x1 + dx / L * (nr + 3), sy = y1 + dy / L * (nr + 3), ex = x2 - dx / L * (nr + 7), ey = y2 - dy / L * (nr + 7);
      const mx = (sx + ex) / 2, my = (sy + ey) / 2, qx = mx + (C - mx) * 0.22, qy = my + (C - my) * 0.22;
      arrows += `<path d="M${sx.toFixed(1)} ${sy.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" class="arr" style="animation-delay:${(k * 0.45).toFixed(2)}s" marker-end="url(#ah)"/>`;
    });
    const nodes = R.map(p => {
      const [x, y, a] = pos[p.player_id]; const lx = C + (rad + nr + 16) * Math.cos(a), ly = C + (rad + nr + 16) * Math.sin(a);
      const anchor = Math.abs(Math.cos(a)) < 0.3 ? 'middle' : (Math.cos(a) > 0 ? 'start' : 'end');
      return `<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${nr}" fill="#0d1319" stroke="#00E5A0" stroke-width="1.5"/><text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-family="JetBrains Mono,monospace" font-size="${N > 12 ? 9 : 11}" fill="#00E5A0" font-weight="700">${esc(p.agent_code)}</text>
        <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}" font-size="${N > 12 ? 10 : 12}" fill="#E8EDF2">${esc(p.nickname)}</text></g>`;
    }).join('');
    return `<div class="rev-card reveal-in"><p class="center mono tiny mute">TARGET NETWORK · 화살표 = 내가 노린 타깃</p>
      <svg class="chain-svg" viewBox="-70 -20 540 440" role="img" aria-label="타깃 관계도"><defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#FF334F"/></marker></defs>
        <circle cx="${C}" cy="${C}" r="${rad}" fill="none" stroke="rgba(0,229,160,.12)" stroke-dasharray="3 6"/>
        <g fill="none" stroke="#FF334F" stroke-width="1.6" opacity=".9">${arrows}</g>${nodes}</svg>
      <div class="list mt12">${chain.map(id => { const p = who(res, id), t = who(res, p.target_id); return `<div class="li"><span class="mono acc">${esc(p.agent_code)}</span><div class="t"><b>${esc(p.nickname)} → ${esc(t.nickname)}</b></div><span class="mono red">${esc(t.agent_code)}</span></div>`; }).join('')}</div></div>`;
  }

  function stepSnipes(res, n, fresh) {
    if (!res.snipes.length) return '<p class="empty">이번 작전에서는 아무도 저격하지 않았습니다.</p>';
    return res.snipes.slice(0, n).map((s, i) => {
      const a = who(res, s.sniper_id), b = who(res, s.target_id);
      return `<div class="rev-card ${i === fresh ? 'reveal-in' : ''}" style="border-color:${s.result === 'HIT' ? 'rgba(0,229,160,.5)' : s.result === 'MISS' ? 'rgba(255,51,79,.5)' : 'rgba(212,175,55,.5)'}">
        <div class="sn-head"><div class="sn-p">${S.avatar(a.avatar)}<b class="mono">AGENT ${esc(a.agent_code)}</b><span class="small">${esc(a.nickname)}</span></div><span class="red">${S.icon.sniper.replace('<svg', '<svg width="30" height="30"')}</span>
        <div class="sn-p">${S.avatar(b.avatar)}<b class="mono">AGENT ${esc(b.agent_code)}</b><span class="small">${esc(b.nickname)}</span></div></div>
        <dl class="kv small mt12"><dt>예상 미션</dt><dd>“${esc(s.guess)}”</dd><dt>실제 미션</dt><dd>${s.actual ? esc(s.actual) : '<span class="mute">일치하는 미션 없음</span>'}</dd><dt>의심 행동</dt><dd class="mute">${esc(s.suspicious)}</dd></dl>
        <div class="between mt12">${tag(s.result, SNIPE[s.result] || s.result)}${pts(s.points)}</div></div>`;
    }).join('');
  }

  function stepJobs(res, n, fresh) {
    return res.jobs.slice(0, n).map((j, i) => {
      const p = who(res, j.player_id);
      return `<div class="rev-card ${i === fresh ? 'reveal-in' : ''}">${agentRow(p, j.job ? `<span class="chip gold mt8">${esc(j.job.name)} · ${esc(j.job.en)}</span>` : '<span class="chip mt8">직업 없음</span>')}
        ${j.uses.length ? `<div class="log">${j.uses.map(u => `<div class="e skill"><time>${S.fmtTime(u.at)}</time><b>${esc(u.text)}</b></div>`).join('')}</div>` : '<p class="small mute">능력을 사용하지 않았습니다.</p>'}</div>`;
    }).join('');
  }

  function stepRanking(res, n, fresh, myId) {
    const rows = res.ranking.slice().reverse(); // 하위 → 상위
    const shown = rows.slice(0, n); const total = rows.length;
    const top3Shown = shown.filter(r => r.rank <= 3);
    const winnerShown = n >= total;
    const row = (r, i) => `<details class="rank-row ${i === fresh ? 'reveal-in' : ''}" style="display:block;${r.player_id === myId ? 'border-color:var(--acc)' : ''}"><summary style="display:grid;grid-template-columns:54px auto 1fr auto;gap:12px;align-items:center;list-style:none;cursor:pointer">
        <span class="rk">${r.rank}</span>${S.avatar(r.avatar)}<span style="min-width:0"><b class="mono acc">AGENT ${esc(r.agent_code)}</b><br><span class="small">${esc(r.nickname)}${r.player_id === myId ? ' <b class="acc">(나)</b>' : ''}</span></span><span class="sc ${r.total < 0 ? 'red' : ''}">${r.total}</span></summary>
        <dl class="kv small mt12"><dt>기본 미션</dt><dd>${r.breakdown.mission} (성공 ${r.success_count}개)</dd><dt>더블 요원</dt><dd>${r.breakdown.double}</dd><dt>돌발 미션</dt><dd>${r.breakdown.emergency}</dd><dt>저격</dt><dd>${r.breakdown.snipe} (성공 ${r.snipe_hits} · 실패 ${r.snipe_misses})</dd><dt>도둑</dt><dd>${r.breakdown.thief}</dd></dl></details>`;
    let html = '';
    if (winnerShown) {
      const w = res.ranking.filter(r => r.rank === 1);
      html += `<div class="winner ${fresh === total - 1 ? 'pending' : ''}" id="winner"><div class="crown">${S.icon.crown.replace('<svg', '<svg width="22" height="22" style="vertical-align:-4px"')} THE LEGENDARY AGENT</div>
        <div style="display:flex;justify-content:center;gap:10px;margin-top:14px">${w.map(x => S.avatar(x.avatar, 'xl')).join('')}</div>
        <div class="mono acc mt12" style="font-size:22px;font-weight:700">${w.map(x => 'AGENT ' + esc(x.agent_code)).join(' · ')}</div><div style="font-size:24px;font-weight:700">${w.map(x => esc(x.nickname)).join(' · ')}</div>
        <div class="big" data-count="${w[0].total}">${w[0].total}</div><div class="mono tiny mute">FINAL SCORE</div></div>`;
    }
    if (top3Shown.length) {
      const by = (k) => res.ranking.filter(r => r.rank === k && shown.includes(r));
      const col = (k, cls) => { const g = by(k); return g.length ? `<div class="pd ${cls}"><div class="pd-avs">${g.slice(0, 3).map(x => S.avatar(x.avatar, g.length > 1 ? '' : 'lg')).join('')}${g.length > 3 ? `<span class="mono small">+${g.length - 3}</span>` : ''}</div><div class="nm">${g.length > 1 ? g.length + '명 공동' : esc(g[0].nickname)}</div><div class="mono small">${g[0].total}P</div><div class="col">${k}</div></div>` : `<div class="pd ${cls}"><div class="col" style="opacity:.25">?</div></div>`; };
      html += `<div class="podium">${col(2, 'p2')}${col(1, 'p1')}${col(3, 'p3')}</div>`;
    }
    html += shown.slice().reverse().map(r => row(r, shown.indexOf(r))).join('');
    return html;
  }

  function stepAwards(res, n, fresh) {
    if (!res.awards.length) return '<p class="empty">수여할 특별상이 없습니다.</p>';
    return res.awards.slice(0, n).map((a, i) => `<div class="award ${i === fresh ? 'reveal-in' : ''}"><div class="medal">${S.icon.crown.replace('<svg', '<svg width="22" height="22"')}</div><div style="flex:1;min-width:0">
      <b class="gold" style="font-size:18px">${esc(a.title)}</b><div class="small mute">${esc(a.desc)}</div>
      <div class="tags mt8">${a.player_ids.map(id => { const p = who(res, id); return `<span class="chip">${S.avatar(p.avatar).replace('class="av ', 'style="width:22px;height:22px;border-radius:6px" class="av ')} ${esc(p.nickname)}</span>`; }).join('')}</div></div></div>`).join('');
  }

  /* ---------------- 결과 화면 ---------------- */
  S.screens.results = (st) => {
    const res = st.results; if (!res) return S.screens.loading();
    const v = rv(); const step = Math.min(v.step, STEPS.length - 1); const total = itemsOf(res, step); const n = Math.min(v.idx, total);
    const key = STEPS[step][0]; const fresh = v.fresh; const myId = st.me && st.me.id;
    let body = '';
    if (n === 0 && key !== 'chain') body = `<div class="center" style="padding:40px 0">${S.radar(st.roster.length)}<p class="mono mute mt16">${esc(STEPS[step][1])}</p><p class="small mute mt8">“다음”을 눌러 하나씩 공개하세요</p></div>`;
    else if (key === 'missions') body = stepMissions(res, n, fresh);
    else if (key === 'chain') body = stepChain(res);
    else if (key === 'snipes') body = stepSnipes(res, n, fresh);
    else if (key === 'jobs') body = stepJobs(res, n, fresh);
    else if (key === 'ranking') body = stepRanking(res, n, fresh, myId);
    else body = stepAwards(res, n, fresh);
    const lastStep = step === STEPS.length - 1, doneStep = n >= total || key === 'chain';
    return `<div class="wrap stage"><div class="center" style="padding-top:6px"><div class="mono tiny gold">OPERATION SECRET 9 · DECLASSIFIED</div><h1 style="font-size:26px;margin-top:6px">${esc(st.room.name)}</h1></div>
      <div class="stage-steps mt12" role="tablist">${STEPS.map(([k, label], i) => `<button role="tab" aria-selected="${i === step}" class="${i === step ? 'on' : ''}" data-act="rv-step" data-i="${i}">${esc(label)}</button>`).join('')}</div>
      <div id="rv-body">${body}</div>
      <div class="rv-bar">
        ${step > 0 ? `<button class="btn" data-act="rv-prev" style="flex:0 0 auto">${S.icon.back}</button>` : ''}
        ${!doneStep ? `<button class="btn pri" style="flex:1" data-act="rv-next">다음 공개 ▶ <small class="mono">${n}/${total}</small></button><button class="btn ghost" data-act="rv-all" style="flex:0 0 auto">모두</button>`
          : (!lastStep ? `<button class="btn pri" style="flex:1" data-act="rv-nextstep">${esc(STEPS[step + 1][1])} ▶</button>` : `<button class="btn gold" style="flex:1" data-act="rv-restart">처음부터 다시 보기</button>`)}
      </div>
      ${S.sess.admin ? `<button class="btn ghost block mt16" data-act="go-admin">${S.icon.console} 통제실 (결과 내보내기 · 초기화)</button>` : ''}
    </div>`;
  };
  /** 공개 직후 연출: 효과음, 1위는 드럼롤 → 불꽃놀이 + 팡파레 + 점수 카운트업 */
  S.after.results = (root, st) => {
    const on = root.querySelector('.stage-steps .on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
    const v = rv(); if (v.fresh < 0) return;
    const key = STEPS[v.step][0]; const res = st.results; v.fresh = -1;
    const w = root.querySelector('#winner.pending');
    if (key === 'ranking' && w) {
      w.style.visibility = 'hidden'; S.sound.play('drumroll');
      setTimeout(() => {
        if (!w.isConnected) return; w.style.visibility = ''; w.classList.add('reveal-in');
        S.sound.play('fanfare'); S.fxFireworks(5200); S.vibrate([100, 60, 100, 60, 300]);
        const big = w.querySelector('[data-count]'); if (big) S.countUp(big, +big.dataset.count, 1800);
      }, S.prefs.anim ? 1900 : 0);
      return;
    }
    if (key === 'ranking') { const r = res.ranking.slice().reverse()[v.idx - 1]; S.sound.play(r && r.rank <= 3 ? 'stamp' : 'reveal'); return; }
    if (key === 'snipes') { const s = res.snipes[v.idx - 1]; S.sound.play(s && s.result === 'HIT' ? 'shot' : s && s.result === 'MISS' ? 'error' : 'stamp'); return; }
    if (key === 'awards') { S.sound.play('success'); return; }
    S.sound.play('reveal');
  };
  function go(step, idx, fresh) { const v = rv(); v.step = step; v.idx = idx; v.fresh = fresh; save(); S.uiKey = 'rv' + step + '.' + idx; S.render(true); }
  Object.assign(S.acts, {
    'rv-next': () => { const v = rv(); go(v.step, v.idx + 1, v.idx); },
    'rv-all': () => { const v = rv(); const t = itemsOf(S.state.results, v.step); go(v.step, t, STEPS[v.step][0] === 'ranking' ? t - 1 : -1); },
    'rv-nextstep': () => { const v = rv(); const s = v.step + 1; go(s, STEPS[s][0] === 'chain' ? 1 : 0, STEPS[s][0] === 'chain' ? 0 : -1); },
    'rv-prev': () => { const v = rv(); go(Math.max(0, v.step - 1), itemsOf(S.state.results, Math.max(0, v.step - 1)), -1); },
    'rv-step': (el) => { const s = +el.dataset.i; go(s, STEPS[s][0] === 'chain' ? 1 : 0, STEPS[s][0] === 'chain' ? 0 : -1); },
    'rv-restart': () => go(0, 0, -1),
  });
})(window.S9 = window.S9 || {});
