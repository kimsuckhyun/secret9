/* ============================================================================
 * SECRET 9 — 방 · 참가 (js/room.js)
 * 메인(오프닝) · 모드 선택 · 새 작전 개설 · 참가 · 복구 · 대기실 ·
 * 오프라인 요원 선택 · 요원 발급(기밀문서 개봉) · 게임 규칙
 * ========================================================================== */
(function (S) {
  'use strict';
  const esc = (v) => S.esc(v);

  /* ======================= 메인 화면 ======================= */
  S.screens.main = () => {
    const live = S.mode === 'live', can = S.liveConfigured();
    const resume = S.auth.hasResume(S.mode);
    return `<div class="wrap opening">
      <div class="op-hero">
        <div class="fade-up" style="display:flex;justify-content:center">${S.radar(9)}</div>
        <span class="stamp in">TOP SECRET</span>
        <div class="op-classified fade-up d1">CLASSIFIED DOCUMENT</div>
        <h1 class="op-title fade-up d1"><span class="op">OPERATION :</span>SECRET <b class="glitch">9</b></h1>
        <p class="op-sub fade-up d2">아무도 믿지 마라.</p>
        <p class="op-line fade-up d2" id="op-line">당신의 평범한 행동이 누군가의 비밀 미션일 수 있습니다.</p>
      </div>
      <div class="seg fade-up d3" role="radiogroup" aria-label="플레이 모드">
        <button role="radio" aria-checked="${live}" class="live ${live ? 'on' : ''}" data-act="mode" data-mode="live"><b>실시간 멀티플레이</b><small>${can ? '각자 휴대폰으로 QR·코드 참가' : '서버 미설정 · README 참고'}</small></button>
        <button role="radio" aria-checked="${!live}" class="offline ${!live ? 'on' : ''}" data-act="mode" data-mode="offline"><b>오프라인 · 한 기기</b><small>서버 없이 한 대를 돌려 쓰기</small></button>
      </div>
      <p class="tiny mute mt8 fade-up d3">${live ? '● 실시간 모드: 모든 진행이 서버에서 처리되고 참가자 화면이 실시간으로 동기화됩니다.' : '● 오프라인 모드: 이 기기 한 대에만 저장됩니다. 실시간 동기화는 되지 않으며 테스트·시연용입니다.'}</p>
      <div class="menu fade-up d4">
        ${resume ? `<button class="btn pri" data-act="resume"><span>${S.icon.play} 이어서 플레이</span><small class="mono">${esc((S.auth.load(S.mode).room) || '')}</small></button>` : ''}
        <button class="btn ${resume ? '' : 'pri'}" data-act="nav" data-to="create"><span>${S.icon.plus} 새 작전 개설</span><small>관리자</small></button>
        <button class="btn" data-act="nav" data-to="join"><span>${S.icon.users} 기존 작전 참가</span><small>작전 코드</small></button>
        <button class="btn" data-act="nav" data-to="rules"><span>${S.icon.book} 게임 규칙 확인</span><small></small></button>
        <button class="btn ghost" data-act="sound-toggle"><span>${S.prefs.sound ? S.icon.soundOn : S.icon.soundOff} 효과음 ${S.prefs.sound ? 'ON' : 'OFF'}</span><small>${S.prefs.anim ? '연출 ON' : '연출 OFF'}</small></button>
      </div>
      <p class="center tiny mute mt24 mono">4–20 AGENTS · 3 MISSIONS · 1 SECRET JOB · NO ELIMINATION</p>
    </div>`;
  };
  S.after.main = (root) => {
    if (S._opened) return; S._opened = true;
    const el = root.querySelector('#op-line'); if (!el || !S.prefs.anim) return;
    const txt = el.textContent; el.textContent = '';
    setTimeout(() => S.typeLines(el, [{ t: txt }], 42), 700);
  };

  Object.assign(S.acts, {
    nav: (el) => { if (el.dataset.to === 'join') { S.prefillRoom = S.prefillRoom || ''; } S.go(el.dataset.to); },
    mode: (el) => {
      const m = el.dataset.mode;
      if (m === 'live' && !S.liveConfigured()) {
        S.alert({ head: 'LIVE MODE', title: '실시간 서버가 설정되지 않았습니다', html: window.S9_BUILD && window.S9_BUILD.offlineOnly
          ? '<p>이 파일은 <b>오프라인 단일 파일 버전</b>입니다. 실시간 멀티플레이는 서버에 배포한 index.html 버전에서 사용할 수 있습니다.</p>'
          : '<p><span class="mono">js/config.js</span> 에 Supabase URL 과 anon 키를 넣고 <span class="mono">supabase/*.sql</span> 을 실행하세요. 자세한 절차는 README.md 에 있습니다.</p>' });
        return;
      }
      if (m === S.mode) return;
      S.setMode(m); S.sound.play('tab'); S.render(true);
    },
    resume: () => { S.sess = S.auth.load(S.mode); S.state = null; S.subscribe(); S.go(S.sess.token || S.mode === 'offline' ? 'play' : (S.sess.admin ? 'admin' : 'play')); },
    'sound-toggle': () => { S.setPref('sound', !S.prefs.sound); if (S.prefs.sound) S.sound.play('ping'); S.render(true); },
    step: (el) => {
      const box = el.closest('.stepper'); const inp = box.querySelector('input'); const out = box.querySelector('output');
      const v = Math.max(+box.dataset.min, Math.min(+box.dataset.max, (+inp.value) + (+el.dataset.d)));
      inp.value = v; out.textContent = v;
    },
    'pick-avatar': (el) => {
      const box = el.closest('.av-pick'); box.querySelectorAll('button').forEach(b => { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', b === el); });
      box.parentElement.querySelector('input[name=avatar]').value = el.dataset.av;
    },
  });

  /* ======================= 공통 입력 부품 ======================= */
  const stepper = (name, label, v, min, max, hint) => `<div class="row-f"><span>${label}${hint ? `<br><small class="mute">${hint}</small>` : ''}</span>
    <div class="stepper" data-min="${min}" data-max="${max}"><button type="button" data-act="step" data-d="-1" aria-label="${label} 줄이기">−</button><output>${v}</output><input type="hidden" name="${name}" value="${v}"><button type="button" data-act="step" data-d="1" aria-label="${label} 늘리기">+</button></div></div>`;
  const toggle = (name, label, on, hint) => `<label class="sw"><span>${label}${hint ? `<br><small class="mute">${hint}</small>` : ''}</span><input type="checkbox" name="${name}" ${on ? 'checked' : ''}></label>`;
  const avatarPick = (sel) => `<input type="hidden" name="avatar" value="${sel}"><div class="av-pick">${Array.from({ length: 12 }, (_, i) => `a${i + 1}`).map(a => `<button type="button" data-act="pick-avatar" data-av="${a}" class="${a === sel ? 'on' : ''}" aria-pressed="${a === sel}" aria-label="아바타 ${a.slice(1)}">${S.avatar(a)}</button>`).join('')}</div>`;
  S.ui = { stepper, toggle, avatarPick };
  const fv = (f, n) => (f.elements[n] ? f.elements[n].value : '');
  const fc = (f, n) => !!(f.elements[n] && f.elements[n].checked);

  /* ======================= 새 작전 개설 ======================= */
  S.screens.create = () => `<div class="wrap"><div class="sec-title"><h2>새 작전 개설</h2><span class="mode-badge ${S.mode === 'live' ? 'live' : 'offline'}">${S.mode === 'live' ? 'LIVE' : 'OFFLINE'}</span></div>
    <form data-form="create" class="panel corner" autocomplete="off">
      <label class="f" for="c-name">작전명 (방 이름)</label><input id="c-name" class="inp" name="name" maxlength="30" required placeholder="예: 2026 겨울 MT 작전" value="">
      <h3 class="mt24">인원 · 시간</h3>
      ${stepper('max_players', '최대 참가 인원', 9, 4, 20, '4~20명')}
      <label class="f" for="c-dur">게임 종료 시간</label>
      <select id="c-dur" class="inp" name="duration"><option value="180">3시간</option><option value="240">4시간</option><option value="360">6시간</option><option value="720">12시간</option><option value="1440">1박 2일 (24시간)</option><option value="custom">종료 시각 직접 지정</option></select>
      <input class="inp mt8 hidden" type="datetime-local" name="end_at" aria-label="종료 시각">
      <p class="hint">시작 버튼을 누른 시점부터 계산합니다. 진행 중에도 통제실에서 연장·단축할 수 있습니다.</p>
      <h3 class="mt24">미션 · 아이템</h3>
      ${stepper('mission_count', '1인당 기본 미션 수', 3, 1, 6, '쉬움→보통→어려움 순으로 지급')}
      ${stepper('snipes', '1인당 저격권', 2, 0, 10)}
      ${stepper('swaps', '1인당 미션 교체권', 1, 0, 5)}
      ${toggle('emergency_on', '돌발 미션 사용', true, '전원에게 긴급 지령 (참가자별로 다른 미션)')}
      ${stepper('emergency_count', '돌발 미션 횟수', 3, 0, 10)}
      ${toggle('emergency_auto', '돌발 미션 자동 발동', true, '끄면 관리자가 통제실에서 직접 발령')}
      ${toggle('jobs_on', '비밀 직업 사용', true, '암살자·탐정·도둑·방패 등 9종 무작위')}
      <h3 class="mt24">현장 상황 <small class="mute">불가능한 미션은 자동 제외</small></h3>
      ${toggle('ctx_food', '음식·음료가 있음', true)}${toggle('ctx_song', '노래를 부를 수 있음', true)}${toggle('ctx_photo', '사진 촬영 가능', true)}${toggle('ctx_touch', '가벼운 신체 접촉 미션 허용', true, '하이파이브·악수 등 — 항상 상대 동의 전제')}
      <h3 class="mt24">관리자</h3>
      ${toggle('admin_plays', '관리자도 게임에 참여', true, '참여하면 진행 중에는 다른 참가자의 비밀 정보를 볼 수 없습니다')}
      <label class="f" for="c-pw">관리자 비밀번호</label><input id="c-pw" class="inp" type="password" name="pw" minlength="4" maxlength="30" required autocomplete="new-password" placeholder="4자 이상">
      <label class="f" for="c-pw2">비밀번호 확인</label><input id="c-pw2" class="inp" type="password" name="pw2" minlength="4" maxlength="30" required autocomplete="new-password">
      <p class="hint">통제실 로그인과 게임 초기화 재인증에 쓰입니다. 서버에는 해시로만 저장됩니다.</p>
      <div class="err" data-err></div>
      <button class="btn pri block mt16">${S.icon.plus} 작전 개설 · 코드 발급</button>
    </form></div>`;
  S.after.create = (root) => {
    const sel = root.querySelector('[name=duration]'), end = root.querySelector('[name=end_at]');
    sel.addEventListener('change', () => { end.classList.toggle('hidden', sel.value !== 'custom'); if (sel.value === 'custom' && !end.value) { const d = new Date(Date.now() + 3 * 3600e3); d.setMinutes(0, 0, 0); end.value = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); } });
  };
  S.forms.create = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    if (fv(f, 'pw') !== fv(f, 'pw2')) { err.textContent = '비밀번호가 서로 다릅니다.'; return; }
    const custom = fv(f, 'duration') === 'custom';
    let end_at = null;
    if (custom) { end_at = new Date(fv(f, 'end_at')).getTime(); if (!end_at || end_at < Date.now() + 30 * 6e4) { err.textContent = '종료 시각은 지금으로부터 30분 이후여야 합니다.'; return; } }
    const settings = {
      max_players: +fv(f, 'max_players'), duration_min: custom ? Math.round((end_at - Date.now()) / 6e4) : +fv(f, 'duration'), end_at,
      mission_count: +fv(f, 'mission_count'), snipes: +fv(f, 'snipes'), swaps: +fv(f, 'swaps'),
      emergency_on: fc(f, 'emergency_on'), emergency_count: +fv(f, 'emergency_count'), emergency_auto: fc(f, 'emergency_auto'),
      jobs_on: fc(f, 'jobs_on'), admin_plays: fc(f, 'admin_plays'),
      ctx: { food: fc(f, 'ctx_food'), song: fc(f, 'ctx_song'), photo: fc(f, 'ctx_photo'), touch: fc(f, 'ctx_touch') },
    };
    try {
      const r = await S.backend.call({ op: 'create_room', name: fv(f, 'name'), admin_password: fv(f, 'pw'), settings });
      S.enterRoom(r.room, { admin: r.admin });
      S.sound.play('stamp');
      await S.alert({ head: 'OPERATION CREATED', title: '작전이 개설되었습니다', html: `<p class="center"><span class="roomcode">${esc(r.room)}</span></p><p class="mute small center mt8">참가자에게 이 작전 코드${S.mode === 'live' ? '나 QR 코드' : ''}를 알려 주세요.</p>
        ${settings.admin_plays ? '<p class="mt12">관리자도 참가하므로 이어서 <b>요원 등록</b>을 진행합니다.</p>' : '<p class="mt12">이제 <b>통제실</b>에서 참가자를 받고 작전을 시작합니다.</p>'}`, ok: settings.admin_plays ? '요원 등록' : '통제실 열기' });
      if (settings.admin_plays) { S.prefillRoom = r.room; S.go('join'); } else S.go('admin');
    } catch (e) { err.textContent = e.message; S.fail(e); }
  });

  /* ======================= 참가 ======================= */
  S.screens.join = (st) => {
    const room = S.prefillRoom || (S.sess && S.sess.room) || '';
    const off = S.mode === 'offline';
    const asAdmin = !!(S.sess.admin && S.sess.room === room && room);
    return `<div class="wrap"><div class="sec-title"><h2>${asAdmin ? '관리자 요원 등록' : '작전 참가'}</h2><span class="mode-badge ${off ? 'offline' : 'live'}">${off ? 'OFFLINE' : 'LIVE'}</span></div>
    <form data-form="join" class="panel corner" autocomplete="off">
      <label class="f" for="j-room">작전 코드</label><input id="j-room" class="inp code" name="room" maxlength="6" required value="${esc(room)}" placeholder="ABC123" autocapitalize="characters" spellcheck="false" ${room ? '' : 'autofocus'}>
      <label class="f" for="j-nick">닉네임 (요원명)</label><input id="j-nick" class="inp" name="nickname" maxlength="12" required placeholder="1~12자, 중복 불가" ${room ? 'autofocus' : ''}>
      <label class="f">프로필 아바타</label>${avatarPick('a' + (1 + Math.floor(Math.random() * 12)))}
      ${off ? `<label class="f" for="j-pin">개인 PIN (숫자 4~6자리)</label><input id="j-pin" class="inp code" name="pin" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" required placeholder="••••" type="password" autocomplete="off">
        <p class="hint">한 기기를 돌려 쓰므로, 내 미션을 다시 볼 때 이 PIN 이 필요합니다. 다른 사람이 보지 않게 입력하세요.</p>`
        : '<p class="hint">등록하면 6자리 인증 코드가 발급됩니다. 브라우저를 닫거나 기기를 바꿀 때 필요하니 꼭 기억하세요.</p>'}
      ${asAdmin ? '<p class="chip gold mt12">관리자 권한으로 참가합니다</p>' : ''}
      <div class="err" data-err></div>
      <button class="btn pri block mt16">${S.icon.check} 요원 등록</button>
    </form>
    <button class="btn ghost block mt12" data-act="nav" data-to="recover">이미 등록했나요? ${off ? 'PIN' : '인증 코드'}로 다시 접속</button></div>`;
  };
  S.forms.join = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    const room = fv(f, 'room').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (room.length !== 6) { err.textContent = '작전 코드 6자리를 입력하세요.'; return; }
    const admin = S.sess.admin && S.sess.room === room ? S.sess.admin : undefined;
    try {
      const r = await S.backend.call({ op: 'join', room, nickname: fv(f, 'nickname'), avatar: fv(f, 'avatar'), pin: fv(f, 'pin') || undefined, admin });
      S.enterRoom(room, { admin: admin || null, token: r.token, player_id: r.player_id, nickname: fv(f, 'nickname').trim(), recovery_code: r.recovery_code });
      S.prefillRoom = '';
      S.sound.play('success');
      if (S.mode === 'live') {
        await S.alert({ head: 'AUTH CODE ISSUED', title: '요원 등록 완료', html: `<p>재접속용 인증 코드</p><p class="center mt8"><span class="roomcode">${esc(r.recovery_code)}</span></p><p class="mute small mt12">브라우저를 닫거나 다른 기기에서 접속할 때 <b>닉네임 + 이 코드</b>로 복구합니다. 사진을 찍거나 메모해 두세요. (설정에서 다시 볼 수 있음)</p>`, ok: '기억했습니다' });
      }
      S.go('play'); S.refresh();
    } catch (e) { err.textContent = e.message; S.fail(e); }
  });

  /* ======================= 복구 (재접속) ======================= */
  S.screens.recover = (st) => {
    const off = S.mode === 'offline'; const room = (st && st.room.code) || S.sess.room || S.prefillRoom || '';
    return `<div class="wrap"><div class="sec-title"><h2>요원 재접속</h2></div>
    ${st && st.room.status !== 'LOBBY' && !off ? '<p class="mute mb12">참가 모집이 마감된 작전입니다. 이미 등록한 요원이라면 인증 코드로 접속하세요.</p>' : ''}
    <form data-form="recover" class="panel corner" autocomplete="off">
      <label class="f" for="r-room">작전 코드</label><input id="r-room" class="inp code" name="room" maxlength="6" required value="${esc(room)}" autocapitalize="characters">
      <label class="f" for="r-nick">닉네임</label><input id="r-nick" class="inp" name="nickname" maxlength="12" required autofocus>
      <label class="f" for="r-code">${off ? '개인 PIN' : '6자리 인증 코드'}</label><input id="r-code" class="inp code" name="code" inputmode="numeric" maxlength="6" required type="password" autocomplete="off">
      <div class="err" data-err></div>
      <button class="btn pri block mt16">${S.icon.unlock} 접속</button>
    </form>
    <p class="tiny mute mt12 center">5회 연속 실패 시 10분간 잠깁니다.</p></div>`;
  };
  S.forms.recover = (f) => S.busy(f.querySelector('button:not([type])'), async () => {
    const err = f.querySelector('[data-err]'); err.textContent = '';
    const room = fv(f, 'room').toUpperCase().replace(/[^A-Z0-9]/g, '');
    try {
      const r = await S.backend.call({ op: 'recover', room, nickname: fv(f, 'nickname'), recovery_code: fv(f, 'code') });
      const keepAdmin = S.sess.room === room ? S.sess.admin : null;
      S.enterRoom(room, { admin: keepAdmin, token: r.token, player_id: r.player_id, nickname: fv(f, 'nickname').trim(), recovery_code: S.mode === 'live' ? fv(f, 'code') : null });
      S.sound.play('unlock'); S.toast('인증 완료 — 작전에 복귀합니다.', 'ok');
      S.go('play'); S.refresh();
    } catch (e) { err.textContent = e.message; S.fail(e); }
  });

  /* ======================= 오프라인: 요원 선택 ======================= */
  S.screens.pick = (st) => {
    const R = st.room; const open = R.status === 'LOBBY';
    return `<div class="wrap"><div class="panel hl corner center fade-up">
        <div class="mono tiny mute">OFFLINE · SHARED DEVICE</div><h2 class="mt8" style="font-size:22px">${esc(R.name)}</h2>
        <p class="mt8"><span class="roomcode" style="font-size:28px">${esc(R.code)}</span></p>
        <p class="mute small mt8">기기를 받은 요원은 자신의 이름을 누르고 PIN 을 입력하세요.<br>다 보면 상단의 <b>문 아이콘</b>으로 잠그고 다음 사람에게 넘깁니다.</p></div>
      <div class="sec-title"><h2>요원 선택</h2><span class="mono mute">${st.roster.length} / ${R.settings.max_players}</span></div>
      <div class="tgrid fade-up d1">${st.roster.map(p => `<button data-act="pick-agent" data-nick="${esc(p.nickname)}">${S.avatar(p.avatar)}<span class="t"><b>${p.agent_code ? 'AGENT ' + esc(p.agent_code) : (p.ready ? 'READY' : 'WAITING')}</b><span>${esc(p.nickname)}</span></span></button>`).join('') || '<p class="empty" style="grid-column:1/-1">아직 등록된 요원이 없습니다.</p>'}</div>
      <div class="stack mt16 fade-up d2">
        ${open ? `<button class="btn pri block" data-act="new-agent">${S.icon.plus} 새 요원 등록</button>` : ''}
        ${R.status === 'FINISHED' ? '<p class="center mute small">최종 결과는 누구나 볼 수 있습니다.</p>' : ''}
        <button class="btn block" data-act="go-admin">${S.icon.console} 관리자 통제실</button>
      </div></div>`;
  };
  Object.assign(S.acts, {
    'new-agent': () => { S.prefillRoom = S.sess.room; S.go('join'); },
    'pick-agent': async (el) => {
      const nick = el.dataset.nick;
      const pin = await S.prompt({ head: 'AUTHENTICATION', title: `${nick} 요원 인증`, html: '<p class="mute small mb12">본인만 볼 수 있게 PIN 을 입력하세요.</p>', type: 'password', inputmode: 'numeric', max: 6, code: true, ok: '접속' });
      if (pin === null) return;
      try {
        const r = await S.api('recover', { nickname: nick, recovery_code: pin });
        // 한 기기 모드: 다른 요원이 기기를 쓰는 동안 통제실이 열려 있지 않도록 관리자 인증도 해제
        S.sess.token = r.token; S.sess.player_id = r.player_id; S.sess.nickname = nick; S.sess.admin = null; S.saveSess();
        S.sound.play('unlock'); S.state = null; S.refresh();
      } catch (e) { S.fail(e); }
    },
  });

  /* ======================= 대기실 ======================= */
  S.joinUrl = (code) => {
    const base = (window.S9_CONFIG && window.S9_CONFIG.PUBLIC_URL) || (location.origin + location.pathname);
    return base.replace(/#.*$/, '').replace(/\?.*$/, '') + '?room=' + encodeURIComponent(code);
  };
  /** 참가 QR + 코드 블록 (대기실·통제실 공용) */
  S.joinBlock = (st) => {
    const R = st.room, live = S.mode === 'live';
    return `<div class="between" style="align-items:center;gap:16px;flex-wrap:wrap">
      ${live ? `<div class="qrbox" data-qr="${esc(S.joinUrl(R.code))}" aria-label="참가 QR 코드"><span class="mono" style="color:#000;font-size:12px">QR 생성 중…</span></div>` : ''}
      <div style="flex:1;min-width:180px"><div class="mono tiny mute">OPERATION CODE</div><div class="roomcode">${esc(R.code)}</div>
        ${live ? `<button class="btn sm ghost mt8" data-act="copy-link" data-url="${esc(S.joinUrl(R.code))}">참가 링크 복사</button>` : '<p class="tiny mute mt8">오프라인: 이 기기에서 차례로 등록하세요.</p>'}</div></div>`;
  };
  /** QR 생성 (qrcodejs, 실시간 모드에서만 로드) */
  S.drawQR = (root) => {
    root.querySelectorAll('[data-qr]').forEach(box => {
      const url = box.dataset.qr;
      const draw = () => { try { box.innerHTML = ''; new window.QRCode(box, { text: url, width: 160, height: 160, colorDark: '#080B10', colorLight: '#ffffff', correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { box.innerHTML = '<span class="mono" style="color:#000;font-size:12px">QR 실패</span>'; } };
      if (window.QRCode) return draw();
      if (!S._qrLoading) {
        S._qrLoading = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
      }
      S._qrLoading.then(draw, () => { box.innerHTML = '<span class="mono" style="color:#000;font-size:12px;padding:8px;text-align:center">QR 불러오기 실패<br>코드로 참가</span>'; });
    });
  };
  S.acts['copy-link'] = async (el) => { try { await navigator.clipboard.writeText(el.dataset.url); S.toast('참가 링크를 복사했습니다.', 'ok'); } catch (e) { S.prompt({ title: '참가 링크', html: `<p class="mono small" style="word-break:break-all">${esc(el.dataset.url)}</p>` }); } };

  S.screens.lobby = (st) => {
    const R = st.room, me = st.me, set = R.settings, n = st.roster.length, ready = st.roster.filter(p => p.ready).length;
    const locked = R.status === 'READY';
    return `<div class="wrap">
      <div class="panel hl corner fade-up"><div class="between"><div><div class="mono tiny mute">${locked ? 'REGISTRATION CLOSED' : 'OPERATION LOBBY'}</div><h2 class="mt8" style="font-size:22px">${esc(R.name)}</h2></div><span class="chip ${locked ? 'gold' : 'acc'}">${locked ? '시작 대기' : '모집 중'}</span></div>
        <div class="mt16">${S.joinBlock(st)}</div></div>
      <div class="panel mt12 fade-up d1"><div class="between"><h3 style="margin:0">참가 요원</h3><span class="mono"><b class="acc">${n}</b> / ${set.max_players} · 준비 ${ready}</span></div>
        <div class="bar mt8"><i style="width:${n / set.max_players * 100}%"></i></div>
        <div class="list mt12">${st.roster.map(p => `<div class="li" ${p.id === me.id ? 'style="border-color:rgba(0,229,160,.5)"' : ''}>${S.avatar(p.avatar)}<div class="t"><b>${esc(p.nickname)}${p.id === me.id ? ' <small class="acc">(나)</small>' : ''}</b><small>${p.is_admin ? '관리자 · ' : ''}${S.mode === 'live' ? (p.online ? '접속 중' : '오프라인') : '등록됨'}</small></div>${S.mode === 'live' ? `<i class="dot ${p.online ? 'on' : ''}"></i>` : ''}<span class="chip ${p.ready ? 'acc' : ''}">${p.ready ? 'READY' : '대기'}</span></div>`).join('')}</div></div>
      ${!locked ? `<button class="btn ${me.ready ? '' : 'pri'} block mt16 fade-up d2" data-act="ready" data-v="${me.ready ? 0 : 1}" style="min-height:58px;font-size:18px">${me.ready ? '준비 취소' : `${S.icon.check} 준비 완료`}</button>` : ''}
      <p class="center mute small mt12">${locked ? '참가가 마감되었습니다. 관리자가 작전을 개시하면 요원 코드와 기밀 미션이 발급됩니다.' : (n < 4 ? `최소 4명이 필요합니다 (현재 ${n}명).` : (ready < n ? '모든 요원이 준비 완료하면 관리자가 참가를 마감하고 작전을 시작합니다.' : '전원 준비 완료 — 관리자의 작전 개시를 기다리는 중'))}</p>
      ${S.sess.admin ? `<button class="btn gold block mt12" data-act="go-admin">${S.icon.console} 통제실 열기 (마감 · 시작)</button>` : ''}
      <div class="panel mt16 fade-up d3"><h3>작전 조건</h3><div class="tags">
        <span class="chip">기본 미션 ${set.mission_count}개</span><span class="chip">저격권 ${set.snipes}</span><span class="chip">교체권 ${set.swaps}</span>
        <span class="chip ${set.emergency_on ? 'amber' : ''}">돌발 미션 ${set.emergency_on ? set.emergency_count + '회' : 'OFF'}</span><span class="chip ${set.jobs_on ? 'gold' : ''}">비밀 직업 ${set.jobs_on ? 'ON' : 'OFF'}</span>
        <span class="chip">${set.end_at ? '종료 ' + S.fmtDT(set.end_at) : '진행 ' + (set.duration_min >= 60 ? Math.round(set.duration_min / 6) / 10 + '시간' : set.duration_min + '분')}</span></div>
        <p class="tiny mute mt8">음주 강요·위험 행동·사생활 침해는 금지입니다. 신체 접촉이 필요한 미션은 반드시 상대의 동의를 먼저 구하세요.</p></div>
    </div>`;
  };
  S.after.lobby = (root) => S.drawQR(root);
  S.acts.ready = (el) => S.busy(el, async () => {
    try { await S.api('set_ready', { ready: el.dataset.v === '1' }); S.sound.play(el.dataset.v === '1' ? 'stamp' : 'click'); await S.refresh(); } catch (e) { S.fail(e); }
  });

  /* ======================= 요원 발급 (기밀문서 개봉) ======================= */
  S.screens.intro = (st) => `<div class="dossier-wrap"><div style="width:100%;max-width:460px">
      <p class="center mono tiny mute mb12">CLASSIFIED DOCUMENT FOR YOUR EYES ONLY</p>
      <div class="folder" id="folder" role="button" tabindex="0" aria-label="기밀문서 개봉">
        <div class="back"></div>
        <div class="doc"><div class="hdr"><span>SECRET 9 · DOSSIER</span><span>LEVEL 9</span></div><div class="lines" id="doc-lines"></div></div>
        <div class="flap"><span class="stamp">CLASSIFIED</span></div><div class="seal">S9</div>
      </div>
      <p class="center mute small mt16" id="intro-hint">주변 사람이 보지 않는지 확인하고 <b>봉인을 탭하여</b> 개봉하세요.</p>
      <button class="btn pri block mt16 hidden" id="intro-go" data-act="intro-done">${S.icon.mission} 기밀 미션 확인</button>
    </div></div>`;
  S.after.intro = (root, st) => {
    const me = st.me, folder = root.querySelector('#folder'), lines = root.querySelector('#doc-lines');
    const L = [
      { t: 'IDENTITY VERIFIED', cls: 'stampline', pause: 300 },
      { t: `AGENT ${me.agent_code}`, cls: 'big', pause: 300 },
      { t: `요원명 : ${me.nickname}` },
      { t: `보안 등급 : LEVEL ${me.security_level}` },
      { t: `비밀 직업 : ${me.job ? me.job.name : '없음'}` },
      { t: `지정 타깃 : ${me.target ? 'AGENT ' + me.target.agent_code + ' (' + me.target.nickname + ')' : '-'}` },
      { t: `기밀 미션 : ${me.missions.filter(m => m.status !== 'REPLACED').length}건 수령` },
      { t: '' },
      { t: '당신의 임무가 시작되었습니다.', pause: 200 },
    ];
    let started = false;
    const open = async () => {
      if (started) return; started = true;
      root.querySelector('#intro-hint').textContent = '';
      S.sound.play('open'); S.vibrate(40);
      if (S.prefs.anim) { folder.classList.add('unseal'); await S.sleep(1900); }
      folder.classList.add('opened');
      await S.typeLines(lines, L, 30);
      if (!lines.isConnected) return;
      S.sound.play('stamp');
      root.querySelector('#intro-go').classList.remove('hidden');
    };
    folder.addEventListener('click', open);
    folder.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  };
  S.acts['intro-done'] = (el) => S.busy(el, async () => {
    try { await S.api('seen_intro'); S.tab = 'mission'; S.saveTab('mission'); await S.refresh(); } catch (e) { S.fail(e); }
  });

  /* ======================= 게임 규칙 ======================= */
  S.screens.rules = () => {
    const roles = (window.S9_DATA && window.S9_DATA.roles) || [];
    return `<div class="wrap rules"><div class="sec-title"><h2>게임 규칙</h2><span class="mono tiny mute">BRIEFING</span></div>
    <div class="panel corner">
      <p><b class="acc">SECRET 9</b> 은 MT·펜션 여행 내내 진행하는 개인전 심리전 게임입니다. 모든 참가자는 비밀 요원이 되어 <b>남몰래 미션을 수행</b>하고, 동시에 <b>다른 사람의 미션을 추리해 저격</b>합니다. 탈락은 없고 누적 점수로 우승자를 가립니다. 중간 순위는 공개되지 않습니다.</p>
      <h3>1. 지급 아이템</h3><ul><li>요원 코드 1개 · 지정 타깃 1명 (게임 끝까지 고정)</li><li>기본 미션 3개 — 쉬움 100P · 보통 200P · 어려움 300P</li><li>비밀 직업 1개 · 저격권 2개 · 미션 교체권 1개</li></ul>
      <h3>2. 미션 수행</h3><ul><li>기밀문서를 개봉해 미션을 확인하고, 실제 활동 중 자연스럽게 수행합니다.</li><li>수행했다면 <b>미션 성공 보고</b>를 제출합니다 (내용·시각·관련 참가자 / 사진·목격자는 선택).</li><li>보고는 임시 제출이며, 게임 종료 후 판정에서 점수가 확정됩니다.</li><li>교체권을 쓰면 같은 난이도의 새 미션으로 바꿀 수 있습니다 (보고 전에만).</li></ul>
      <h3>3. 저격</h3><ul><li>누군가의 행동이 수상하면 <b>대상 · 의심 행동 · 예상 미션 · 근거</b>를 적어 저격합니다. 제출하면 취소할 수 없습니다.</li><li>성공 <b class="acc">+200P</b> · 실패 <b class="red">−100P</b>. 저격당한 미션은 발각 처리되어 0점이 됩니다.</li><li>“이상한 행동” 같은 막연한 추측은 인정되지 않습니다. 미션의 핵심 행동·조건이 맞아야 성공입니다.</li><li>같은 미션을 여러 명이 맞히면 <b>가장 먼저 저격한 사람</b>만 점수를 얻습니다.</li><li>저격 결과는 게임이 끝날 때까지 비공개입니다.</li></ul>
      <h3>4. 비밀 직업 (각 1회)</h3><ul>${roles.map(r => `<li><b class="gold">${esc(r.name)}</b> — ${esc(r.desc)}</li>`).join('')}</ul><p class="small mute">능력의 효과와 사용 기록은 최종 공개 전까지 본인만 알 수 있습니다.</p>
      <h3>5. 돌발 미션</h3><ul><li>게임 중 경보와 함께 긴급 지령이 도착합니다. 참가자마다 다른 지령이며 제한 시간(5~10분) 안에 수행하고 보고하면 <b class="amber">+50P</b>.</li><li>제한 시간은 서버 시간 기준이며 새로고침해도 초기화되지 않습니다. 화면이 꺼져 있었다면 돌아왔을 때 남은 시간이 표시됩니다.</li></ul>
      <h3>6. 점수 계산 순서</h3><p class="small">기본 미션 확정 → 돌발 미션 → 저격 판정 → 방패·유령 방어 → 발각 미션 무효 → 암살자 → 더블 요원 → 저격 점수 → 도둑 → 최종 순위. 음수 점수도 가능합니다. 동점이면 기본 미션 성공 수 → 저격 성공 수 → 어려움 미션 성공 수 순으로 비교합니다.</p>
      <h3>7. 최종 공개 · 시상</h3><p class="small">미션 공개 → 타깃 관계도 → 저격 기록 → 직업·능력 → 순위 발표 순서로 공개합니다. 전설의 요원 · 명사수상 · 헛다리상 · 투명인간상 · 공공의 적 · 긴급 출동상 · 미션 집착상 · 반전의 주인공 특별상이 있습니다.</p>
      <h3>8. 안전 수칙</h3><ul><li class="red">음주 강요, 위험한 행동, 사생활 침해는 금지입니다.</li><li>신체 접촉이 필요한 미션은 반드시 상대의 동의를 먼저 구합니다.</li><li>싫다는 사람에게 미션을 강요하지 않습니다. 게임보다 사람이 먼저입니다.</li></ul>
    </div><button class="btn block mt16" data-act="back">${S.icon.back} 돌아가기</button></div>`;
  };
  S.acts.back = () => { if (history.length > 1) history.back(); else S.go('main'); };
})(window.S9 = window.S9 || {});
