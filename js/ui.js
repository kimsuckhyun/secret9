/* ============================================================================
 * SECRET 9 — UI 공통 (js/ui.js)
 * DOM 헬퍼, 이스케이프(XSS 방지), 아이콘·아바타 SVG, 토스트·다이얼로그·시트,
 * 연출 효과(조준경, 경고등, 불꽃놀이, 타이핑, 노이즈), 사용자 설정.
 * ========================================================================== */
(function (S) {
  'use strict';

  /* ---------------- 기본 헬퍼 ---------------- */
  S.$ = (sel, root) => (root || document).querySelector(sel);
  S.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  /** 모든 사용자 입력은 화면에 넣기 전에 반드시 esc() 를 거친다 (XSS 방지) */
  S.esc = (v) => String(v === undefined || v === null ? '' : v).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  S.nl2br = (v) => S.esc(v).replace(/\n/g, '<br>');
  S.skew = 0;                                    // 서버 시각 - 기기 시각
  S.now = () => Date.now() + S.skew;             // 서버 기준 현재 시각
  const p2 = (n) => String(n).padStart(2, '0');
  /** 남은 시간 → "HH:MM:SS" / "MM:SS" */
  S.fmtLeft = (ms) => {
    ms = Math.max(0, ms); const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return h ? `${p2(h)}:${p2(m)}:${p2(x)}` : `${p2(m)}:${p2(x)}`;
  };
  S.fmtTime = (t) => { if (!t) return '--:--'; const d = new Date(t); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  S.fmtDT = (t) => { if (!t) return '-'; const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  S.stars = (d) => '★'.repeat(d) + '☆'.repeat(3 - d);
  S.DIFF = { 1: '쉬움', 2: '보통', 3: '어려움' };
  S.MSTATUS = {
    ASSIGNED: ['미개봉', 'mute'], IN_PROGRESS: ['IN PROGRESS', 'acc'], SUBMITTED: ['REPORTED', 'gold'],
    APPROVED: ['APPROVED', 'acc'], REJECTED: ['REJECTED', 'red'], EXPOSED: ['EXPOSED', 'red'], REPLACED: ['REPLACED', 'mute'], EXPIRED: ['EXPIRED', 'mute'],
  };
  S.rid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  S.sleep = (ms) => new Promise(r => setTimeout(r, ms));

  /* ---------------- 사용자 설정 (효과음 · 애니메이션 · CRT · 진동) ---------------- */
  const PREF_KEY = 's9.prefs';
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  S.prefs = Object.assign({ sound: true, anim: !reduce, crt: !reduce, vibe: true }, (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch (e) { return {}; } })());
  S.applyPrefs = () => {
    document.body.classList.toggle('no-anim', !S.prefs.anim);
    document.body.classList.toggle('no-crt', !S.prefs.crt);
  };
  S.setPref = (k, v) => { S.prefs[k] = v; try { localStorage.setItem(PREF_KEY, JSON.stringify(S.prefs)); } catch (e) { } S.applyPrefs(); };
  S.vibrate = (pat) => { if (S.prefs.vibe && navigator.vibrate) try { navigator.vibrate(pat); } catch (e) { } };

  /* ---------------- 아이콘 (선형 SVG) ---------------- */
  const ic = (d, extra) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra || ''}>${d}</svg>`;
  S.icon = {
    home: ic('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>'),
    mission: ic('<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h5"/>'),
    sniper: ic('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>'),
    skill: ic('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
    log: ic('<path d="M4 6h16M4 12h16M4 18h10"/>'),
    gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
    lock: ic('<rect x="4" y="11" width="16" height="10" rx="2"/><path class="shackle" d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
    unlock: ic('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>'),
    back: ic('<path d="M15 18l-6-6 6-6"/>'),
    close: ic('<path d="M6 6l12 12M18 6L6 18"/>'),
    check: ic('<path d="M5 12l5 5 9-10"/>'),
    alert: ic('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>'),
    users: ic('<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M16 4a4 4 0 0 1 0 8M22 21c0-3-2-5-4-5.5"/>'),
    clock: ic('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    shield: ic('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>'),
    eye: ic('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
    swap: ic('<path d="M4 7h13l-3-3M20 17H7l3 3"/>'),
    photo: ic('<rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M8 6l1.5-2h5L16 6"/>'),
    soundOn: ic('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 8a5 5 0 0 1 0 8M19.5 5.5a9 9 0 0 1 0 13"/>'),
    soundOff: ic('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/>'),
    radio: ic('<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>'),
    door: ic('<path d="M14 3H6v18h8"/><path d="M10 12h11M18 9l3 3-3 3"/>'),
    plus: ic('<path d="M12 5v14M5 12h14"/>'),
    edit: ic('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
    trash: ic('<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>'),
    crown: ic('<path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/>'),
    book: ic('<path d="M4 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4z"/><path d="M20 4h-4a3 3 0 0 0-3 3"/><path d="M20 4v14h-6"/>'),
    play: ic('<path d="M7 4l13 8-13 8z"/>'),
    download: ic('<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>'),
    refresh: ic('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
    console: ic('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9l3 2-3 2M12 13h4"/>'),
    siren: ic('<path d="M6 18v-6a6 6 0 0 1 12 0v6"/><path d="M4 18h16v3H4zM12 2v2M4.2 5.2l1.4 1.4M19.8 5.2l-1.4 1.4"/>'),
  };

  /* ---------------- 요원 아바타 12종 (절차적 SVG) ---------------- */
  const AV = [
    ['#00E5A0', 'hat'], ['#FF334F', 'shades'], ['#D4AF37', 'headset'], ['#FFB800', 'beanie'],
    ['#5AC8FA', 'mask'], ['#B388FF', 'cap'], ['#FF7AB6', 'hood'], ['#7FA7FF', 'earpiece'],
    ['#C6FF4A', 'tophat'], ['#FF8A3D', 'bandana'], ['#2FE0D8', 'goggles'], ['#E8EDF2', 'bowtie'],
  ];
  function accessory(kind, c) {
    switch (kind) {
      case 'hat': return `<path d="M15 22h34" stroke="${c}" stroke-width="4" stroke-linecap="round"/><path d="M21 22l2-10c3-2 15-2 18 0l2 10z" fill="${c}"/><path d="M22 18h20" stroke="#0a0f14" stroke-width="2"/>`;
      case 'shades': return `<rect x="20" y="25" width="10" height="6" rx="2" fill="${c}"/><rect x="34" y="25" width="10" height="6" rx="2" fill="${c}"/><path d="M30 27h4" stroke="${c}" stroke-width="2"/>`;
      case 'headset': return `<path d="M19 30a13 13 0 0 1 26 0" fill="none" stroke="${c}" stroke-width="3"/><rect x="16" y="27" width="6" height="9" rx="2" fill="${c}"/><rect x="42" y="27" width="6" height="9" rx="2" fill="${c}"/><path d="M19 36c0 5 4 7 9 7" fill="none" stroke="${c}" stroke-width="2"/>`;
      case 'beanie': return `<path d="M20 24a12 12 0 0 1 24 0z" fill="${c}"/><rect x="19" y="21" width="26" height="5" rx="2" fill="${c}" opacity=".75"/><circle cx="32" cy="11" r="3" fill="${c}"/>`;
      case 'mask': return `<path d="M19 25c4-3 22-3 26 0v5c-4 2-8 2-13 0-5 2-9 2-13 0z" fill="${c}"/><ellipse cx="26" cy="27.5" rx="2.8" ry="1.8" fill="#0a0f14"/><ellipse cx="38" cy="27.5" rx="2.8" ry="1.8" fill="#0a0f14"/>`;
      case 'cap': return `<path d="M21 24a11 11 0 0 1 22 0z" fill="${c}"/><path d="M40 23h10c0 2-3 3-10 3z" fill="${c}"/>`;
      case 'hood': return `<path d="M17 44c-3-12 1-28 15-28s18 16 15 28h-5c1-8 0-18-10-18s-11 10-10 18z" fill="${c}" opacity=".9"/>`;
      case 'earpiece': return `<path d="M21 27h9M34 27h9" stroke="${c}" stroke-width="3" stroke-linecap="round"/><circle cx="44" cy="31" r="2" fill="${c}"/><path d="M44 33c1 4-2 5-1 9s-2 4-1 7" fill="none" stroke="${c}" stroke-width="1.4"/>`;
      case 'tophat': return `<rect x="23" y="6" width="18" height="14" rx="1" fill="${c}"/><path d="M17 20h30" stroke="${c}" stroke-width="3.4" stroke-linecap="round"/><path d="M23 16h18" stroke="#0a0f14" stroke-width="2"/><circle cx="38" cy="28" r="3.2" fill="none" stroke="${c}" stroke-width="1.6"/>`;
      case 'bandana': return `<path d="M20 31c6 3 18 3 24 0l-2 9c-4 3-16 3-20 0z" fill="${c}"/><path d="M26 34l3 3M33 35l3 2" stroke="#0a0f14" stroke-width="1.2"/>`;
      case 'goggles': return `<path d="M19 27h26" stroke="${c}" stroke-width="2"/><circle cx="26" cy="27" r="4.5" fill="#0a0f14" stroke="${c}" stroke-width="2.4"/><circle cx="38" cy="27" r="4.5" fill="#0a0f14" stroke="${c}" stroke-width="2.4"/><circle cx="26" cy="27" r="1.6" fill="${c}"/><circle cx="38" cy="27" r="1.6" fill="${c}"/>`;
      case 'bowtie': return `<path d="M21 22c2-8 20-9 22 0-6-3-15-3-22 0z" fill="${c}" opacity=".85"/><path d="M26 50l6 3 6-3v6l-6-3-6 3z" fill="${c}"/>`;
    }
    return '';
  }
  /** 아바타 SVG (a1~a12) */
  S.avatarSvg = (id) => {
    const i = Math.max(1, Math.min(12, parseInt(String(id || 'a1').slice(1), 10) || 1));
    const [c, kind] = AV[i - 1];
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><radialGradient id="g${i}" cx="50%" cy="30%" r="80%"><stop offset="0" stop-color="${c}" stop-opacity=".28"/><stop offset="1" stop-color="#080B10"/></radialGradient></defs>
<rect width="64" height="64" fill="url(#g${i})"/><path d="M0 16h64M0 32h64M0 48h64M16 0v64M32 0v64M48 0v64" stroke="${c}" stroke-opacity=".08"/>
<path d="M8 64c2-12 11-18 24-18s22 6 24 18z" fill="#1a232d"/><path d="M26 47l6 9 6-9z" fill="#c9d1db"/><path d="M31 49h2l1 9h-4z" fill="#0a0f14"/>
<rect x="28" y="36" width="8" height="10" fill="#2a3540"/><ellipse cx="32" cy="28" rx="11" ry="13" fill="#2f3b47"/>${accessory(kind, c)}</svg>`;
  };
  S.avatar = (id, cls) => `<span class="av ${cls || ''}">${S.avatarSvg(id)}</span>`;

  /* ---------------- 토스트 ---------------- */
  S.toast = (msg, kind, ms) => {
    const box = S.$('#toasts'); if (!box) return;
    const el = document.createElement('div'); el.className = 'toast ' + (kind || ''); el.setAttribute('role', 'status'); el.textContent = msg;
    box.appendChild(el); setTimeout(() => el.remove(), ms || 2800);
  };

  /* ---------------- 레이어 (시트 · 다이얼로그) ---------------- */
  const stack = [];
  function layer() { return S.$('#layer'); }
  function mount(html, cls, onClose) {
    const bd = document.createElement('div'); bd.className = 'backdrop';
    const el = document.createElement('div'); el.className = cls; el.innerHTML = html;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    layer().append(bd, el);
    const item = { bd, el, onClose };
    stack.push(item);
    bd.addEventListener('click', () => { if (cls.indexOf('sheet') === 0) close(item); });
    setTimeout(() => { const f = el.querySelector('[autofocus]'); if (f) f.focus(); }, 60);
    return item;
  }
  function close(item, val) {
    const i = stack.indexOf(item); if (i < 0) return;
    stack.splice(i, 1); item.bd.remove(); item.el.remove();
    if (item.onClose) item.onClose(val);
  }
  S.layerOpen = () => stack.length > 0;
  /** 아래에서 올라오는 시트. 반환: { el, close() } */
  S.sheet = (html, opts) => {
    opts = opts || {};
    const item = mount(`<div class="grab"></div><div class="in">${html}</div>`, 'sheet ' + (opts.cls || ''), opts.onClose);
    item.el.addEventListener('click', (e) => { const b = e.target.closest('[data-close]'); if (b) close(item); });
    return { el: item.el, close: () => close(item) };
  };
  S.closeAll = () => { while (stack.length) close(stack[stack.length - 1]); };
  /** 확인 팝업 (window.confirm 대체). 반환: Promise<boolean> */
  S.confirm = (opts) => new Promise((resolve) => {
    const o = typeof opts === 'string' ? { html: S.esc(opts) } : opts;
    const item = mount(`${o.head ? `<div class="dh">${S.esc(o.head)}</div>` : ''}${o.title ? `<h2 style="font-size:20px;margin-bottom:10px">${S.esc(o.title)}</h2>` : ''}<div>${o.html || ''}</div>
      <div class="btn-row">${o.cancel === false ? '' : `<button class="btn ghost" data-v="0">${S.esc(o.cancel || '취소')}</button>`}<button class="btn ${o.danger ? 'danger solid' : 'pri'}" data-v="1">${S.esc(o.ok || '확인')}</button></div>`,
    'dialog' + (o.danger || o.warn ? ' warn' : ''), (v) => resolve(!!v));
    item.el.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { if (S.sound) S.sound.play('click'); close(item, b.dataset.v === '1'); } });
  });
  S.alert = (opts) => S.confirm(Object.assign({ cancel: false }, typeof opts === 'string' ? { html: S.esc(opts) } : opts));
  /** 비밀번호 / 텍스트 입력 팝업. 반환: Promise<string|null> */
  S.prompt = (opts) => new Promise((resolve) => {
    const item = mount(`${o(opts.head) ? `<div class="dh">${S.esc(opts.head)}</div>` : ''}<h2 style="font-size:20px;margin-bottom:8px">${S.esc(opts.title || '')}</h2>${opts.html || ''}
      <form><input class="inp${opts.code ? ' code' : ''}" type="${opts.type || 'text'}" ${opts.inputmode ? `inputmode="${opts.inputmode}"` : ''} maxlength="${opts.max || 60}" autocomplete="off" autofocus placeholder="${S.esc(opts.placeholder || '')}">
      <div class="btn-row"><button type="button" class="btn ghost" data-v="0">취소</button><button class="btn ${opts.danger ? 'danger solid' : 'pri'}">${S.esc(opts.ok || '확인')}</button></div></form>`,
    'dialog' + (opts.danger ? ' warn' : ''), (v) => resolve(v === undefined ? null : v));
    const inp = item.el.querySelector('input');
    item.el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close(item, inp.value); });
    item.el.querySelector('[data-v="0"]').addEventListener('click', () => close(item, null));
  });
  function o(x) { return !!x; }

  /* ---------------- 버튼 잠금 (중복 클릭 방지) ---------------- */
  /** fn 실행 동안 버튼을 비활성화. 같은 버튼 연타 시 두 번째 클릭은 무시 */
  S.busy = async (btn, fn) => {
    if (btn && btn.classList.contains('busy')) return;
    if (btn) { btn.classList.add('busy'); btn.setAttribute('aria-busy', 'true'); }
    try { return await fn(); } finally { if (btn && btn.isConnected) { btn.classList.remove('busy'); btn.removeAttribute('aria-busy'); } }
  };

  /* ---------------- 연출 효과 ---------------- */
  function fxLayer(block) {
    const el = document.createElement('div'); el.className = 'fx-layer' + (block ? ' block' : '');
    document.body.appendChild(el); return el;
  }
  /** 디지털 노이즈 텍스처 생성 */
  S.makeNoise = () => {
    const el = S.$('#fx-noise'); if (!el) return;
    try {
      const c = document.createElement('canvas'); c.width = c.height = 160; const x = c.getContext('2d'); const d = x.createImageData(160, 160);
      for (let i = 0; i < d.data.length; i += 4) { const v = Math.random() * 255 | 0; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
      x.putImageData(d, 0, 0); el.style.backgroundImage = `url(${c.toDataURL()})`;
    } catch (e) { }
  };
  /** 저격 조준경 연출 (약 1.9초) */
  S.fxScope = async (label) => {
    if (S.sound) S.sound.play('scope');
    if (!S.prefs.anim) { if (S.sound) setTimeout(() => S.sound.play('shot'), 200); S.vibrate([60, 40, 120]); return; }
    const el = fxLayer(true);
    el.innerHTML = `<div class="scope"><svg viewBox="0 0 200 200" fill="none" stroke="#FF334F" stroke-width="1.2"><circle cx="100" cy="100" r="96" stroke-width="2"/><circle cx="100" cy="100" r="60" opacity=".5"/><circle cx="100" cy="100" r="3" fill="#FF334F"/><path d="M100 4v76M100 120v76M4 100h76M120 100h76" stroke-width="1.6"/><path d="M90 60h20M90 140h20M60 90v20M140 90v20" opacity=".7"/>${[1, 2, 3, 4].map(k => `<path d="M${100 + k * 18} 97v6M${100 - k * 18} 97v6M97 ${100 + k * 18}h6M97 ${100 - k * 18}h6"/>`).join('')}</svg><div class="flash"></div><div class="lbl">${S.esc(label || 'TARGET LOCKED')}</div></div>`;
    await S.sleep(1250); if (S.sound) S.sound.play('shot'); S.vibrate([60, 40, 120]);
    await S.sleep(700); el.remove();
  };
  /** 긴급 경고등 전체 화면. 버튼을 누르면 resolve */
  S.fxAlarm = (html) => new Promise((resolve) => {
    const el = fxLayer(true); S._alarmLayer = el;
    el.innerHTML = `<div class="alarm" role="alertdialog" aria-modal="true"><div class="beacon"></div><div class="box">${html}</div></div>`;
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-ack]'); if (b) { el.remove(); resolve(true); } });
    return el;
  });
  /** 불꽃놀이 (캔버스 파티클) */
  S.fxFireworks = (ms) => {
    if (!S.prefs.anim) return;
    const el = fxLayer(false); const c = document.createElement('canvas'); el.appendChild(c);
    const dpr = Math.min(2, window.devicePixelRatio || 1); const W = innerWidth, H = innerHeight;
    c.width = W * dpr; c.height = H * dpr; c.style.width = W + 'px'; c.style.height = H + 'px';
    const g = c.getContext('2d'); g.scale(dpr, dpr);
    const cols = ['#D4AF37', '#00E5A0', '#FF334F', '#FFB800', '#E8EDF2', '#ffe9a6'];
    const parts = []; const end = performance.now() + (ms || 4500); let nextBurst = 0;
    function burst() {
      const x = W * (0.15 + Math.random() * 0.7), y = H * (0.12 + Math.random() * 0.4), col = cols[Math.random() * cols.length | 0], n = 60 + Math.random() * 40;
      for (let i = 0; i < n; i++) { const a = Math.PI * 2 * i / n, v = 1.5 + Math.random() * 3.5; parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, col }); }
      if (S.sound) S.sound.play('pop');
    }
    function frame(t) {
      if (t < end && t > nextBurst) { burst(); nextBurst = t + 380 + Math.random() * 420; }
      g.clearRect(0, 0, W, H); g.globalCompositeOperation = 'lighter';
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.x += p.vx; p.y += p.vy; p.vy += 0.05; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.012;
        if (p.life <= 0) { parts.splice(i, 1); continue; }
        g.globalAlpha = p.life; g.fillStyle = p.col; g.beginPath(); g.arc(p.x, p.y, 2.2, 0, 7); g.fill();
      }
      if (t < end || parts.length) requestAnimationFrame(frame); else el.remove();
    }
    requestAnimationFrame(frame);
  };
  /**
   * 타이핑 텍스트. lines: [{t:'문자열', cls:'big'}...]
   * 애니메이션이 꺼져 있으면 즉시 모두 표시.
   */
  S.typeLines = async (el, lines, speed) => {
    el.innerHTML = '';
    for (const ln of lines) {
      const span = document.createElement('div'); if (ln.cls) span.className = ln.cls; el.appendChild(span);
      if (!S.prefs.anim) { span.textContent = ln.t; continue; }
      span.classList.add('caret');
      for (let i = 0; i < ln.t.length; i++) {
        span.textContent = ln.t.slice(0, i + 1);
        if (i % 2 === 0 && S.sound) S.sound.play('type');
        await S.sleep(speed || 34);
        if (!el.isConnected) return;
      }
      span.classList.remove('caret');
      await S.sleep(ln.pause || 160);
    }
  };
  /** 숫자 카운트업 */
  S.countUp = (el, to, ms) => {
    if (!S.prefs.anim) { el.textContent = to; return; }
    const from = 0, t0 = performance.now(); ms = ms || 1400;
    (function step(t) { const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); })(t0);
  };

  /* ---------------- 레이더 ---------------- */
  S.radar = (n, cls) => {
    let b = ''; const N = Math.min(n || 0, 14);
    for (let i = 0; i < N; i++) { const a = (i * 137.5) * Math.PI / 180, r = 18 + ((i * 29) % 28); b += `<i class="blip${i % 5 === 3 ? ' r' : ''}" style="left:${50 + Math.cos(a) * r}%;top:${50 + Math.sin(a) * r}%;animation-delay:${(i * 0.37) % 2.4}s"></i>`; }
    return `<div class="radar ${cls || ''}" aria-hidden="true"><div class="sweep"></div>${b}</div>`;
  };

  /* ---------------- 사진 압축 (보고서 첨부) ---------------- */
  /** 이미지 파일 → JPEG dataURL (긴 변 maxSide, 최대 maxBytes) */
  S.compressImage = (file, maxSide, maxBytes) => new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('이미지 파일만 첨부할 수 있습니다.'));
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      try {
        let w = img.naturalWidth, h = img.naturalHeight; const k = Math.min(1, maxSide / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
        const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
        let q = 0.82, out = c.toDataURL('image/jpeg', q);
        while (out.length > maxBytes && q > 0.3) { q -= 0.12; out = c.toDataURL('image/jpeg', q); }
        URL.revokeObjectURL(url);
        if (out.length > maxBytes) return reject(new Error('사진 용량이 너무 큽니다.'));
        resolve(out);
      } catch (e) { reject(new Error('사진을 처리하지 못했습니다.')); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 읽지 못했습니다.')); };
    img.src = url;
  });
})(window.S9 = window.S9 || {});
