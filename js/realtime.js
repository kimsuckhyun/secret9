/* ============================================================================
 * SECRET 9 — 백엔드 연결 (js/realtime.js)
 *
 * 화면 코드는 S9.api(op, params) 하나만 사용한다. 실제 처리는 모드에 따라:
 *   · LocalBackend  (MODE A 오프라인) : js/engine.js 를 LocalStorage 위에서 실행
 *   · RemoteBackend (MODE B 실시간)   : Supabase RPC public.s9_call 호출
 *                                       + Realtime(s9_signals) 구독 + 주기적 폴링
 * 두 백엔드는 docs/API.md 의 같은 계약을 따른다.
 * ========================================================================== */
(function (S) {
  'use strict';

  /** 서버가 거절한 요청 (메시지는 사용자에게 그대로 표시) */
  class ApiError extends Error { constructor(msg, code) { super(msg); this.code = code || 'API'; } }
  S.ApiError = ApiError;

  /* ---------------- MODE A: 오프라인 ---------------- */
  class LocalBackend {
    constructor() {
      this.key = 's9.offline.db.v1'; this.kind = 'offline'; this.subs = []; this.mem = null;
      // 저장소를 쓸 수 없는 환경(일부 미리보기·사생활 보호 모드)에서는 메모리에 보관 — 새로고침하면 초기화됨
      try { localStorage.setItem('s9.probe', '1'); localStorage.removeItem('s9.probe'); } catch (e) { this.mem = { rooms: {} }; }
    }
    load() {
      if (this.mem) return JSON.parse(JSON.stringify(this.mem));
      try { return JSON.parse(localStorage.getItem(this.key)) || { rooms: {} }; } catch (e) { return { rooms: {} }; }
    }
    save(db) {
      // 오래된 방 정리 (7일 지난 방은 삭제) — 저장 공간 확보
      const lim = Date.now() - 7 * 864e5;
      for (const k of Object.keys(db.rooms)) if ((db.rooms[k].created_at || 0) < lim) delete db.rooms[k];
      if (this.mem) { this.mem = JSON.parse(JSON.stringify(db)); return; }
      localStorage.setItem(this.key, JSON.stringify(db));
    }
    /** 엔진 호출: 읽기 → 처리 → 저장 (동기, 한 탭 안에서는 원자적) */
    async call(p) {
      if (!window.S9Engine) throw new ApiError('게임 엔진을 불러오지 못했습니다.');
      const db = this.load(); db.debug = false;
      let res;
      try { res = window.S9Engine.call(db, p); }
      catch (e) { if (e instanceof window.S9Engine.S9Error) throw new ApiError(e.message); console.error(e); throw new ApiError('처리 중 오류가 발생했습니다.'); }
      try { this.save(db); }
      catch (e) { throw new ApiError('기기 저장 공간이 부족합니다. 사진 없이 다시 시도하세요.', 'QUOTA'); }
      return JSON.parse(JSON.stringify(res));
    }
    /** 같은 브라우저의 다른 탭에서 바뀌면 알림 (테스트용 멀티 탭) */
    subscribe(room, cb) {
      if (this.mem) return () => { };
      const h = (e) => { if (e.key === this.key) cb('storage'); };
      window.addEventListener('storage', h);
      return () => window.removeEventListener('storage', h);
    }
  }

  /* ---------------- MODE B: 실시간 (Supabase) ---------------- */
  class RemoteBackend {
    constructor(url, key) {
      this.url = url.replace(/\/+$/, ''); this.key = key; this.kind = 'live'; this.client = null; this.channel = null;
    }
    /** 모든 게임 동작은 서버 함수 하나로 전달된다. 점수·판정·권한은 서버에서만 처리 */
    async call(p) {
      let res;
      try {
        res = await fetch(this.url + '/rest/v1/rpc/s9_call', {
          method: 'POST', cache: 'no-store',
          // 레거시 anon 키(JWT)는 Authorization 에도 넣고, 새 publishable 키(sb_publishable_…)는 apikey 헤더만 사용
          headers: Object.assign({ 'Content-Type': 'application/json', apikey: this.key }, /^eyJ/.test(this.key) ? { Authorization: 'Bearer ' + this.key } : {}),
          body: JSON.stringify({ p }),
        });
      } catch (e) { throw new ApiError('서버에 연결할 수 없습니다. 네트워크를 확인하세요.', 'NET'); }
      let body = null; try { body = await res.json(); } catch (e) { }
      if (!res.ok) {
        const msg = body && (body.message || body.error) ? (body.message || body.error) : `서버 오류 (${res.status})`;
        throw new ApiError(msg, res.status >= 500 ? 'SERVER' : 'API');
      }
      return body;
    }
    /** s9_signals 테이블 변경(버전 증가)을 구독 → 상태 재요청 */
    subscribe(room, cb, onStatus) {
      if (!window.supabase || !window.supabase.createClient) { if (onStatus) onStatus('none'); return () => { }; }
      try {
        if (!this.client) this.client = window.supabase.createClient(this.url, this.key, { auth: { persistSession: false, autoRefreshToken: false } });
        if (this.channel) this.client.removeChannel(this.channel);
        this.channel = this.client.channel('s9-' + room)
          .on('postgres_changes', { event: '*', schema: 'public', table: 's9_signals', filter: 'room_code=eq.' + room }, () => cb('realtime'))
          .subscribe((st) => { if (onStatus) onStatus(st); });
      } catch (e) { if (onStatus) onStatus('error'); }
      return () => { try { if (this.channel) this.client.removeChannel(this.channel); this.channel = null; } catch (e) { } };
    }
  }

  S.LocalBackend = LocalBackend;
  S.RemoteBackend = RemoteBackend;
  S.liveConfigured = () => {
    const c = window.S9_CONFIG || {};
    return !!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY) && !(window.S9_BUILD && window.S9_BUILD.offlineOnly);
  };
  /** 모드에 맞는 백엔드 생성 */
  S.makeBackend = (mode) => {
    if (mode === 'live') { const c = window.S9_CONFIG; return new RemoteBackend(c.SUPABASE_URL, c.SUPABASE_ANON_KEY); }
    return new LocalBackend();
  };

  /* ---------------- 네트워크 상태 표시 ---------------- */
  S.net = { ok: true, rt: 'none' };
  S.setNet = (ok) => {
    if (S.net.ok === ok) return; S.net.ok = ok;
    const bar = S.$('#netbar'); if (bar) bar.classList.toggle('on', !ok);
    if (S.renderTop) S.renderTop();
  };

  /**
   * 서버 호출 공통 함수: 방 코드·세션 토큰·관리자 토큰을 자동으로 붙인다.
   * 실패 시 ApiError 를 던진다 (호출하는 쪽에서 S.fail 로 표시).
   */
  S.api = async (op, params) => {
    const s = S.sess || {};
    const p = Object.assign({ op, room: s.room, token: s.token || undefined, admin: s.admin || undefined }, params || {});
    try {
      const r = await S.backend.call(p);
      S.setNet(true);
      return r;
    } catch (e) {
      if (e.code === 'NET' || e.code === 'SERVER') { S.setNet(false); S.scheduleReconnect && S.scheduleReconnect(); }
      throw e;
    }
  };
  /** 오류 표시 (토스트 + 효과음) */
  S.fail = (e) => {
    const msg = e && e.message ? e.message : String(e);
    if (S.sound) S.sound.play('error'); S.vibrate(80);
    S.toast(msg, 'err', 3600);
  };
})(window.S9 = window.S9 || {});
