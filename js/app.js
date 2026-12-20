/* ============================================================================
 * SECRET 9 — 앱 코어 (js/app.js)
 * 부팅, 모드 선택, 라우팅, 상태 동기화(실시간 구독 + 폴링 + 복귀 시 재요청),
 * 상단바 · 하단 메뉴, 개인 대시보드(HOME) · 활동 기록(LOG) · 판정 대기 화면.
 * ========================================================================== */
(function (S) {
  'use strict';
  S.acts = S.acts || {};      // data-act="이름" 클릭 처리기
  S.forms = S.forms || {};    // form[data-form="이름"] 제출 처리기
  S.screens = S.screens || {};
  S.after = S.after || {};    // 렌더 직후 실행 (QR 생성, 연출 시작 등)
  S.state = null;
  S.sess = { mode: 'offline' };
  S.tab = (() => { try { return sessionStorage.getItem('s9.tab'); } catch (e) { return null; } })() || 'home';
  S.saveTab = (t) => { try { sessionStorage.setItem('s9.tab', t); } catch (e) { } };
  const TABS = [['home', 'HOME', 'home'], ['mission', 'MISSION', 'mission'], ['sniper', 'SNIPER', 'sniper'], ['skill', 'SKILL', 'skill'], ['log', 'LOG', 'log']];

  /* ======================= 라우팅 ======================= */
  S.route = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'main');
  S.go = (r) => { const h = r === 'main' ? '#/' : '#/' + r; if (location.hash !== h) location.hash = h; else S.render(true); };

  /* ======================= 모드 · 백엔드 ======================= */
  /** MODE A(offline) / MODE B(live) 전환. 서버 설정이 없으면 live 는 선택 불가 */
  S.setMode = (mode) => {
    if (mode === 'live' && !S.liveConfigured()) mode = 'offline';
    if (S.unsub) { S.unsub(); S.unsub = null; }
    S.mode = mode; S.auth.setMode(mode);
    S.backend = S.makeBackend(mode);
    S.sess = S.auth.load(mode);
    S.state = null; S.setNet(true);
    S.subscribe();
  };
  /** 방 변경 알림 구독 */
  S.subscribe = () => {
    if (S.unsub) { S.unsub(); S.unsub = null; }
    if (!S.sess.room) return;
    S.unsub = S.backend.subscribe(S.sess.room, () => S.refresh(), (st) => { S.net.rt = st; });
  };
  /** 방 입장(세션 교체) */
  S.enterRoom = (room, patch) => {
    S.sess = Object.assign({ mode: S.mode, room }, patch || {});
    S.auth.save(S.sess); S.state = null; S.noticeSeen = null; S.subscribe();
  };
  S.saveSess = () => S.auth.save(S.sess);

  /* ======================= 상태 동기화 ======================= */
  let inflight = null, again = false, retryT = null, retryMs = 3000;
  /** 서버에서 내 시점의 상태(view)를 다시 받아온다 */
  S.refresh = () => {
    if (!S.sess.room) return Promise.resolve(null);
    if (inflight) { again = true; return inflight; }
    inflight = (async () => {
      const t0 = Date.now();
      try {
        const st = await S.api('state', { as: S.route() === 'admin' ? 'admin' : undefined });
        S.skew = st.server_now - Math.round((t0 + Date.now()) / 2);
        retryMs = 3000;
        S.onState(st);
      } catch (e) {
        if (e.code === 'API' && /존재하지 않는 작전/.test(e.message)) {
          S.auth.forget(S.sess); S.sess = { mode: S.mode }; S.state = null; S.toast(e.message, 'err'); S.go('main');
        }
      } finally { inflight = null; if (again) { again = false; S.refresh(); } }
      return S.state;
    })();
    return inflight;
  };
  /** 네트워크 끊김 → 자동 재연결 (지수 백오프) */
  S.scheduleReconnect = () => {
    if (retryT) return;
    retryT = setTimeout(async () => { retryT = null; await S.refresh(); if (!S.net.ok) { retryMs = Math.min(retryMs * 1.6, 20000); S.scheduleReconnect(); } }, retryMs);
  };

  /** 새 상태 반영: 세션 만료 감지, 단계 전환 알림, 공지·돌발 미션 감지 → 렌더 */
  S.onState = (st) => {
    const prev = S.state; const r = S.route();
    if (r !== 'admin' && S.sess.token && !st.me) {
      S.sess.token = null; S.sess.player_id = null; S.saveSess();
      S.toast(S.mode === 'live' ? '세션이 만료되었습니다. 인증 코드로 다시 접속하세요.' : '요원 인증이 해제되었습니다.', 'err', 4200);
    }
    if (r === 'admin' && S.sess.admin && st.role !== 'admin') {
      S.sess.admin = null; S.saveSess(); S.toast('관리자 인증이 만료되었습니다. 다시 로그인하세요.', 'err');
    }
    S.state = st;
    if (prev && prev.room && prev.room.code === st.room.code && prev.room.status !== st.room.status) {
      const s = st.room.status;
      if (s === 'ACTIVE') { S.sound.play('open'); S.tab = 'home'; }
      if (s === 'REVIEW') { S.sound.play('warn'); S.vibrate([200, 100, 200]); S.toast('작전 종료 — 판정 단계로 전환되었습니다.'); }
      if (s === 'FINISHED') { S.sound.play('drumroll'); S.toast('최종 결과가 공개되었습니다.', 'ok'); }
      if (s === 'LOBBY' && prev.room.status !== 'READY') { S.toast('작전이 초기화되었습니다.'); }
    }
    // 새 공지 (종료 30분 전 / 10분 전 등)
    const ns = st.notices || []; const last = ns.length ? ns[ns.length - 1].at : 0;
    if (S.noticeSeen == null || (prev && prev.room.code !== st.room.code)) S.noticeSeen = last;
    else if (last > S.noticeSeen) {
      ns.filter(n => n.at > S.noticeSeen).forEach(n => {
        if (n.kind === 'warning') { S.sound.play('warn'); S.vibrate([150, 80, 150]); S.toast('⚠ ' + n.text, 'err', 5000); }
      });
      S.noticeSeen = last;
    }
    if (S.emergency) S.emergency.check(st);
    S.render();
  };

  /* ======================= 렌더링 ======================= */
  let lastKey = '', lastId = '';
  /** 현재 라우트 + 상태로 화면 결정 → 바뀐 경우에만 다시 그림 (입력 중인 시트는 유지) */
  S.render = (force) => {
    const r = S.route(), st = S.state, main = S.$('#main'); if (!main) return;
    let id = r, html = '', nav = false, cls = '';
    const statusKey = st ? st.room.status + st.room.started_at : '';
    const sk = () => st ? JSON.stringify([st.room, st.roster, st.me, st.admin, st.emergency, st.notices, st.role, st.emergency_used]) : '';
    let key = null;
    if (r === 'play' || r === 'admin') {
      if (!S.sess.room) { S.go('main'); return; }
      if (!st) { S.refresh(); id = 'loading'; html = S.screens.loading(); key = 'loading'; }
    }
    if (!html) switch (r) {
      case 'main': html = S.screens.main(); key = 'main' + S.mode; break;
      case 'create': html = S.screens.create(); key = 'create' + S.mode; break;
      case 'join': html = S.screens.join(); key = 'join' + S.mode + (S.sess.room || ''); break;
      case 'recover': html = S.screens.recover(); key = 'recover'; break;
      case 'rules': html = S.screens.rules(); key = 'rules'; break;
      case 'admin':
        if (!S.sess.admin || st.role !== 'admin') { id = 'admin-login'; html = S.screens.adminLogin(st); key = id + st.room.code; }
        else { id = 'admin'; html = S.screens.admin(st); cls = 'wide'; key = id + sk() + (S.uiKey || ''); }
        break;
      case 'play': {
        const me = st.me, s = st.room.status;
        if (!me && s === 'FINISHED' && st.results) { id = 'results'; html = S.screens.results(st); key = 'results' + statusKey + (S.uiKey || ''); }
        else if (!me) {
          if (S.mode === 'offline') { id = 'pick'; html = S.screens.pick(st); }
          else if (s === 'LOBBY') { id = 'join'; html = S.screens.join(st); key = 'join-live' + st.room.code; }
          else { id = 'recover'; html = S.screens.recover(st); key = 'recover' + st.room.code; }
        } else if (s === 'LOBBY' || s === 'READY') { id = 'lobby'; html = S.screens.lobby(st); }
        else if (s === 'ACTIVE' && !me.intro_seen) { id = 'intro'; html = S.screens.intro(st); key = 'intro' + statusKey + me.id; }
        else if (s === 'ACTIVE') {
          if (!TABS.some(t => t[0] === S.tab)) S.tab = 'home';
          id = 'tab-' + S.tab; nav = true; html = S.screens[S.tab](st);
        } else if (s === 'REVIEW') { id = 'review'; html = S.screens.review(st); }
        else { id = 'results'; html = S.screens.results(st); key = 'results' + statusKey + (S.uiKey || ''); }
        break;
      }
      default: S.go('main'); return;
    }
    if (key === null) key = id + sk() + '|' + (S.uiKey || '');
    if (!force && key === lastKey) { S.renderTop(); return; }
    const sameScreen = id === lastId; const y = window.scrollY;
    lastKey = key; lastId = id;
    main.className = 'screen' + (nav ? ' has-nav' : '') + (cls ? ' ' + cls : '') + (sameScreen ? '' : ' enter');
    main.dataset.screen = id;
    main.innerHTML = html;
    if (sameScreen) window.scrollTo(0, y); else window.scrollTo(0, 0);
    S.renderTop(); S.renderNav(nav);
    const a = S.after[id] || S.after[id.split('-')[0]]; if (a) try { a(main, st); } catch (e) { console.error(e); }
    S.tick();
  };
  S.rerender = () => S.render(true);

  /** 상단바: 로고 · 모드 표시 · 관리자/요원 전환 · 기기 넘기기 · 설정 */
  S.renderTop = () => {
    const top = S.$('#top'); if (!top) return;
    const r = S.route(), st = S.state;
    const live = S.mode === 'live';
    const badge = live ? (S.net.ok ? '<span class="mode-badge live" title="실시간 멀티플레이 모드">LIVE<span class="xs"> · 실시간</span></span>' : '<span class="mode-badge down" title="연결 끊김 — 재연결 중">LIVE<span class="xs"> · 연결 끊김</span></span>')
      : '<span class="mode-badge offline" title="오프라인 · 한 기기 모드 (실시간 아님)">OFFLINE<span class="xs"> · 한 기기</span></span>';
    let btns = '';
    if (r === 'play' && S.sess.admin) btns += `<button class="icon-btn" data-act="go-admin" aria-label="관리자 통제실">${S.icon.console}</button>`;
    if (r === 'admin') btns += `<button class="icon-btn" data-act="go-play" aria-label="요원 화면">${S.icon.users}</button>`;
    if (!live && r === 'play' && st && st.me) btns += `<button class="icon-btn" data-act="hand-over" aria-label="기기 넘기기">${S.icon.door}</button>`;
    if (!live && r === 'admin' && st && st.role === 'admin') btns += `<button class="icon-btn" data-act="hand-over" aria-label="통제실 잠금">${S.icon.lock}</button>`;
    const home = r !== 'main' ? `<button class="icon-btn" data-act="home" aria-label="메인으로">${S.icon.back}</button>` : '';
    top.innerHTML = `${home}<div class="brand glitch">SECRET <b>9</b></div>${badge}<div class="sp"></div>${btns}<button class="icon-btn" data-act="settings" aria-label="설정">${S.icon.gear}</button>`;
  };
  /** 하단 고정 메뉴 (게임 진행 중) */
  S.renderNav = (on) => {
    const nav = S.$('#nav'); if (!nav) return;
    nav.classList.toggle('hidden', !on); if (!on) { nav.innerHTML = ''; return; }
    const me = S.state && S.state.me; const em = me && me.emergency && me.emergency.status === 'IN_PROGRESS';
    const opened = me ? me.missions.filter(m => m.status === 'ASSIGNED').length : 0;
    nav.className = 'bnav' + (S.tab === 'sniper' ? ' sniper' : '');
    nav.innerHTML = TABS.map(([k, label, icon]) => {
      const badge = k === 'mission' && (opened || em) ? `<i class="badge">${em ? '!' : opened}</i>` : '';
      return `<button data-act="tab" data-tab="${k}" class="${S.tab === k ? 'on' : ''}" aria-label="${label}" aria-current="${S.tab === k ? 'page' : 'false'}">${S.icon[icon]}<span>${label}</span>${badge}</button>`;
    }).join('');
  };

  /* ======================= 매초 갱신 (시계) ======================= */
  let kickAt = 0;
  S.tick = () => {
    const n = S.now();
    S.$$('[data-until]').forEach(el => {
      const left = +el.dataset.until - n; el.textContent = S.fmtLeft(left);
      if (el.classList.contains('clock') && !el.dataset.fixed) { el.classList.toggle('warn', left < 30 * 60000 && left >= 10 * 60000); el.classList.toggle('crit', left < 10 * 60000); }
    });
    const st = S.state;
    if (S._alarmOpen && S._alarmEnds && n >= S._alarmEnds) S.emergency.dismiss();
    if (st && st.room.status === 'ACTIVE' && n - kickAt > 4000) {
      const ends = [st.room.ends_at, st.emergency && st.emergency.ends_at, st.me && st.me.emergency && st.me.emergency.ends_at].filter(Boolean);
      if (ends.some(e => n >= e + 500 && n - e < 120000)) { kickAt = n; S.refresh(); }
    }
  };

  /* ======================= 공통 화면 ======================= */
  S.screens.loading = () => `<div class="wrap center" style="padding-top:18vh">${S.radar(5)}<p class="mono mute mt16">SECURE CHANNEL CONNECTING…</p><p class="mute small mt8">보안 채널에 접속하는 중입니다</p></div>`;

  /** 남은 시간 시계 */
  S.clock = (until, cls) => `<span class="clock ${cls || ''}" data-until="${until}">${S.fmtLeft(until - S.now())}</span>`;
  S.agentLabel = (st, id) => { const p = st.roster.find(x => x.id === id); return p ? `AGENT ${p.agent_code || '???'} · ${S.esc(p.nickname)}` : '알 수 없음'; };
  S.player = (st, id) => st.roster.find(x => x.id === id) || null;

  /** HOME — 개인 대시보드 (다른 참가자의 점수·순위는 표시하지 않음) */
  S.screens.home = (st) => {
    const me = st.me, R = st.room;
    const live = me.missions.filter(m => m.status !== 'REPLACED');
    const reported = live.filter(m => ['SUBMITTED', 'APPROVED', 'REJECTED'].includes(m.status)).length;
    const tg = me.target;
    const ammo = (n, max) => `<span class="ammo">${Array.from({ length: Math.max(n, max) }, (_, i) => `<i class="${i < n ? '' : 'off'}"></i>`).join('')}</span>`;
    const notices = (st.notices || []).slice(-6).reverse();
    return `<div class="wrap">
      ${S.emergency.banner(st)}
      <div class="idcard fade-up">${S.avatar(me.avatar, 'xl')}<div>
        <div class="mono tiny mute">IDENTITY VERIFIED</div>
        <div class="code">AGENT ${S.esc(me.agent_code)}</div><div class="nm">${S.esc(me.nickname)}</div>
        <div class="meta"><span class="chip acc">LEVEL ${me.security_level}</span>${me.job ? `<button class="chip gold" data-act="tab" data-tab="skill">${S.esc(me.job.name)}</button>` : ''}${me.is_admin ? '<span class="chip">관리자</span>' : ''}</div>
      </div></div>
      <div class="panel hl corner mt12 fade-up d1"><div class="between"><div><div class="mono tiny mute">OPERATION ENDS IN</div>${S.clock(R.ends_at)}</div>${S.radar(st.roster.length, 'sm')}</div>
        <p class="tiny mute mt8">종료 예정 ${S.fmtDT(R.ends_at)} · 돌발 지령 ${st.emergency_used}/${st.emergency_total}</p></div>
      <div class="grid2 mt12 fade-up d2">
        <button class="stat" data-act="tab" data-tab="mission" style="text-align:left;cursor:pointer"><div class="k">미션 보고</div><div class="v">${reported}<small> / ${live.length}</small></div><div class="bar mt8"><i style="width:${live.length ? reported / live.length * 100 : 0}%"></i></div></button>
        <div class="stat acc"><div class="k">승인된 미션 점수</div><div class="v">${me.score.approved}<small> P</small></div><div class="tiny mute mt8">판정 대기 ${me.score.pending} P</div></div>
        <button class="stat" data-act="tab" data-tab="sniper" style="text-align:left;cursor:pointer"><div class="k">남은 저격권</div><div class="mt8">${ammo(me.snipes_left, 2)}</div></button>
        <div class="stat"><div class="k">남은 교체권</div><div class="v">${me.swaps_left}</div></div>
      </div>
      <div class="panel mt12 fade-up d3"><h3>${S.icon.sniper.replace('<svg', '<svg width="16" height="16"')} 지정 타깃</h3>
        ${tg ? `<div class="li">${S.avatar(tg.avatar)}<div class="t"><b class="mono acc">AGENT ${S.esc(tg.agent_code)}</b><small>${S.esc(tg.nickname)}</small></div><span class="chip red">TARGET</span></div>
        <p class="tiny mute mt8">‘타깃’이 들어간 미션은 이 요원을 대상으로 수행합니다. 타깃은 게임 끝까지 바뀌지 않습니다.</p>` : '<p class="mute">타깃 정보 없음</p>'}
      </div>
      <div class="panel mt12 fade-up d4"><h3>작전 공지</h3><div class="notice-list">${notices.length ? notices.map(n => `<div class="n ${S.esc(n.kind)}"><time>${S.fmtTime(n.at)}</time><span>${S.esc(n.text)}</span></div>`).join('') : '<p class="mute small">공지가 없습니다.</p>'}</div></div>
      <p class="center tiny mute mt16">다른 요원의 점수와 순위는 최종 공개 전까지 비공개입니다.</p>
    </div>`;
  };

  /** LOG — 개인 활동 기록 */
  S.screens.log = (st) => {
    const me = st.me;
    const rows = me.log.slice().reverse();
    return `<div class="wrap"><div class="sec-title"><h2>ACTIVITY LOG</h2><span class="mono tiny mute">AGENT ${S.esc(me.agent_code)}</span></div>
      <div class="panel"><div class="log">${rows.length ? rows.map(e => `<div class="e ${S.esc(e.kind)}"><time>${S.fmtTime(e.at)}</time><b>${S.esc(e.text)}</b></div>`).join('') : '<p class="mute">기록이 없습니다.</p>'}</div></div>
      ${me.skill_logs.length ? `<div class="sec-title"><h2>능력 사용 결과</h2></div><div class="panel"><div class="log">${me.skill_logs.map(e => `<div class="e skill"><time>${S.fmtTime(e.at)}</time><b>${S.esc(e.text)}</b></div>`).join('')}</div></div>` : ''}
      ${me.snipes.length ? `<div class="sec-title"><h2>저격 기록</h2><span class="tiny mute">결과는 최종 공개 때</span></div><div class="panel"><div class="log">${me.snipes.map(s => `<div class="e snipe"><time>${S.fmtTime(s.created_at)}</time><b>${S.agentLabel(st, s.target_id)} — “${S.esc(s.guess)}”</b></div>`).join('')}</div></div>` : ''}
    </div>`;
  };

  /** 게임 종료 후 판정 대기 화면 (참가자) */
  S.screens.review = (st) => {
    const me = st.me; const ms = me.missions.filter(m => m.status !== 'REPLACED');
    return `<div class="wrap center" style="padding-top:4vh">
      <div class="fade-up"><span class="stamp in">OPERATION CLOSED</span></div>
      <h1 class="mt24 fade-up d1" style="font-size:28px">작전 종료</h1>
      <p class="mute mt8 fade-up d1">모든 임무가 종료되었습니다. 관리자가 미션과 저격을 판정하고 있습니다.<br>최종 결과는 판정이 끝나면 이 화면에 공개됩니다.</p>
      <div class="mt24 fade-up d2" style="display:flex;justify-content:center">${S.radar(st.roster.length)}</div>
      <div class="panel mt24 fade-up d3" style="text-align:left"><h3>내 미션 보고 현황</h3><div class="list">
        ${ms.map(m => `<div class="li"><span class="mono gold">#${m.slot}</span><div class="t"><b>${S.esc(m.content)}</b><small>${S.DIFF[m.difficulty]} · ${m.points}P</small></div><span class="chip ${S.MSTATUS[m.status][1]}">${S.MSTATUS[m.status][0]}</span></div>`).join('')}
      </div></div>
      ${S.sess.admin ? `<button class="btn pri block mt16" data-act="go-admin">${S.icon.console} 통제실에서 판정하기</button>` : ''}
    </div>`;
  };

  /* ======================= 공통 동작 ======================= */
  Object.assign(S.acts, {
    home: () => S.go('main'),
    'go-admin': () => S.go('admin'),
    'go-play': () => S.go('play'),
    tab: (el) => { const t = el.dataset.tab; if (S.tab === t) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; } S.tab = t; S.saveTab(t); S.sound.play('tab'); S.render(true); },
    /** 오프라인: 다음 사람에게 기기 넘기기 (내 세션 삭제) */
    'hand-over': async () => {
      const ok = await S.confirm({ head: 'HAND OVER', title: '기기 넘기기', html: '<p>현재 화면을 잠그고 요원 선택 화면으로 돌아갑니다.<br>다시 보려면 본인 PIN 이 필요합니다.</p>', ok: '잠그기' });
      if (!ok) return;
      S.auth.dropPlayer(S.sess); S.state = null; S.closeAll(); S.go('play'); S.refresh();
      S.toast('잠금 완료 — 다음 요원에게 기기를 넘기세요.');
    },
    settings: () => S.openSettings(),
  });

  /** 설정 시트: 효과음 · 애니메이션 · CRT · 진동, 인증 코드, 나가기 */
  S.openSettings = () => {
    const P = S.prefs; const s = S.sess;
    const sw = (k, label, desc) => `<label class="sw"><span>${label}<br><small class="mute">${desc}</small></span><input type="checkbox" data-pref="${k}" ${P[k] ? 'checked' : ''}></label>`;
    const sh = S.sheet(`<h2>설정</h2><p class="mute small">이 기기에만 적용됩니다.</p>
      <div class="mt12">${sw('sound', '효과음', '버튼·미션·저격·경보 사운드')}${sw('anim', '애니메이션', '기밀문서 개봉·조준경·경고등·시상식 연출')}${sw('crt', 'CRT 효과', '주사선·노이즈 화면 효과')}${sw('vibe', '진동', '돌발 미션·저격 시 진동 (지원 기기)')}</div>
      ${s.room ? `<div class="panel mt16"><dl class="kv"><dt>모드</dt><dd>${S.mode === 'live' ? '실시간 멀티플레이' : '오프라인 · 한 기기'}</dd><dt>작전 코드</dt><dd class="mono acc">${S.esc(s.room)}</dd>
        ${s.nickname ? `<dt>요원명</dt><dd>${S.esc(s.nickname)}</dd>` : ''}
        ${S.mode === 'live' && s.recovery_code ? `<dt>인증 코드</dt><dd><button class="btn sm ghost" data-reveal="${S.esc(s.recovery_code)}">눌러서 보기</button></dd>` : ''}</dl>
        ${S.mode === 'live' && s.recovery_code ? '<p class="tiny mute mt8">브라우저를 닫거나 다른 기기에서 접속할 때 닉네임과 이 코드로 복구합니다.</p>' : ''}</div>` : ''}
      <div class="stack mt16"><button class="btn block" data-close data-act="rules">${S.icon.book} 게임 규칙</button>
      ${s.room ? `<button class="btn danger block" data-act="leave">${S.icon.door} 이 기기에서 작전 나가기</button>` : ''}
      <button class="btn ghost block" data-close>닫기</button></div>
      <p class="center tiny mute mt16 mono">SECRET 9 · v1.0</p>`);
    sh.el.addEventListener('change', (e) => { const k = e.target.dataset.pref; if (k) { S.setPref(k, e.target.checked); if (k === 'sound' && e.target.checked) S.sound.play('ping'); } });
    sh.el.addEventListener('click', (e) => { const b = e.target.closest('[data-reveal]'); if (b) { b.outerHTML = `<b class="mono acc" style="font-size:20px;letter-spacing:.2em">${S.esc(b.dataset.reveal)}</b>`; } });
  };
  S.acts.rules = () => S.go('rules');
  S.acts.leave = async () => {
    const ok = await S.confirm({ head: 'WARNING', title: '작전 나가기', html: `<p>이 기기에 저장된 세션을 삭제합니다.</p>${S.mode === 'live' ? '<p class="mute small">게임 기록은 서버에 남아 있으며, 닉네임과 인증 코드로 다시 들어올 수 있습니다.</p>' : '<p class="mute small">게임 데이터는 이 기기에 남아 있습니다. 작전 코드로 다시 들어올 수 있습니다.</p>'}`, ok: '나가기', danger: true });
    if (!ok) return;
    S.auth.forget(S.sess); if (S.unsub) S.unsub(); S.unsub = null; S.sess = { mode: S.mode }; S.state = null; S.closeAll(); S.go('main');
  };

  /* ======================= 부팅 ======================= */
  /** 오프라인 엔진용 원본 데이터 (단일 파일 빌드에는 미리 포함됨) */
  S.loadData = async () => {
    if (window.S9_DATA) return window.S9_DATA;
    const get = (f) => fetch('data/' + f, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(f); return r.json(); });
    const [missions, roles, emergency, words] = await Promise.all([get('missions.json'), get('roles.json'), get('emergency_missions.json'), get('words.json')]);
    window.S9_DATA = { missions, roles, emergency, words };
    return window.S9_DATA;
  };

  S.boot = async () => {
    S.applyPrefs(); S.makeNoise();
    try { await S.loadData(); } catch (e) { console.warn('data load failed', e); }
    const q = new URLSearchParams(location.search);
    const qroom = (q.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    let mode = S.auth.getMode() || (S.liveConfigured() ? 'live' : 'offline');
    if (qroom && S.liveConfigured()) mode = 'live';
    S.setMode(mode);
    if (qroom && S.mode === 'live') {
      history.replaceState(null, '', location.pathname);
      const saved = S.auth.load('live', qroom);
      if (saved.token || saved.admin) { S.sess = saved; S.auth.save(saved); S.subscribe(); location.hash = '#/play'; }
      else { S.sess = { mode: 'live', room: qroom }; S.prefillRoom = qroom; location.hash = '#/join'; }
    }
    // 이벤트 위임
    document.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
      const fn = S.acts[el.dataset.act]; if (!fn) return;
      if (el.tagName === 'A') e.preventDefault();
      if (el.dataset.act !== 'tab') S.sound.play('click');
      fn(el, e);
    });
    document.addEventListener('submit', (e) => {
      const f = e.target.closest('form[data-form]'); if (!f) return;
      e.preventDefault(); const fn = S.forms[f.dataset.form]; if (fn) fn(f, e);
    });
    window.addEventListener('hashchange', () => { S.closeAll(); if ((S.route() === 'play' || S.route() === 'admin') && S.sess.room) S.refresh(); S.render(true); });
    // 화면 잠금 해제 / 앱 복귀 시 즉시 동기화
    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.sess.room) S.refresh(); });
    window.addEventListener('online', () => { if (S.sess.room) S.refresh(); });
    window.addEventListener('offline', () => { if (S.mode === 'live') S.setNet(false); });
    setInterval(S.tick, 1000);
    // 폴링: 실시간 구독이 살아 있으면 느리게, 아니면 빠르게 (돌발 미션 자동 발동도 이 호출로 처리됨)
    (function poll() {
      const fast = S.mode === 'offline' || S.net.rt !== 'SUBSCRIBED';
      const ms = S.mode === 'offline' ? 5000 : (fast ? 5000 : ((window.S9_CONFIG && window.S9_CONFIG.POLL_MS) || 15000));
      setTimeout(() => { if (S.sess.room && !document.hidden && (S.route() === 'play' || S.route() === 'admin')) S.refresh(); poll(); }, ms);
    })();
    S.render(true);
  };
  document.addEventListener('DOMContentLoaded', () => S.boot());
})(window.S9 = window.S9 || {});
