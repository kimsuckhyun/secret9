/* ============================================================================
 * SECRET 9 — 세션 · 인증 (js/auth.js)
 *
 * 저장하는 것은 "내" 세션 토큰과 인증 코드뿐이다. 다른 참가자의 정보는 기기에 저장하지 않는다.
 *  · 실시간 모드 : localStorage 에 방별 세션 저장 → 새로고침·화면 잠금 후에도 자동 복구
 *                 브라우저를 지웠다면 닉네임 + 6자리 인증 코드로 복구 (recover)
 *  · 오프라인 모드: 한 기기를 돌려 쓰므로 세션은 sessionStorage 에만 두고
 *                 "기기 넘기기" 시 즉시 삭제. 다시 볼 때는 본인 PIN 으로 인증.
 * ========================================================================== */
(function (S) {
  'use strict';
  const K = { mode: 's9.mode', live: 's9.live.sessions', liveLast: 's9.live.last', offRoom: 's9.off.room', offSess: 's9.off.sess' };
  const read = (store, k, d) => { try { return JSON.parse(store.getItem(k)) || d; } catch (e) { return d; } };
  const write = (store, k, v) => { try { if (v === null) store.removeItem(k); else store.setItem(k, JSON.stringify(v)); } catch (e) { } };

  S.auth = {
    getMode() { return read(localStorage, K.mode, null); },
    setMode(m) { write(localStorage, K.mode, m); },

    /** 저장된 세션 불러오기 (모드별) */
    load(mode, room) {
      if (mode === 'live') {
        const all = read(localStorage, K.live, {});
        const code = room || read(localStorage, K.liveLast, null);
        return code && all[code] ? Object.assign({ mode, room: code }, all[code]) : (code ? { mode, room: code } : { mode });
      }
      const r = room || read(localStorage, K.offRoom, null);
      const ss = read(sessionStorage, K.offSess, {});
      return Object.assign({ mode, room: r }, ss.room === r ? ss : {});
    },
    /** 현재 세션 저장 */
    save(sess) {
      if (!sess || !sess.room) return;
      const keep = { token: sess.token || null, admin: sess.admin || null, player_id: sess.player_id || null, nickname: sess.nickname || null, recovery_code: sess.recovery_code || null };
      if (sess.mode === 'live') {
        const all = read(localStorage, K.live, {}); all[sess.room] = keep;
        write(localStorage, K.live, all); write(localStorage, K.liveLast, sess.room);
      } else {
        write(localStorage, K.offRoom, sess.room);
        write(sessionStorage, K.offSess, Object.assign({ room: sess.room }, keep, { recovery_code: null }));
      }
    },
    /** 오프라인: 기기 넘기기 → 이 기기의 개인 세션 삭제 */
    dropPlayer(sess) { sess.token = null; sess.player_id = null; sess.nickname = null; sess.recovery_code = null; if (sess.mode !== 'live') sess.admin = null; S.auth.save(sess); },
    /** 이 방에서 완전히 나가기 */
    forget(sess) {
      if (sess.mode === 'live') {
        const all = read(localStorage, K.live, {}); delete all[sess.room]; write(localStorage, K.live, all);
        if (read(localStorage, K.liveLast, null) === sess.room) write(localStorage, K.liveLast, null);
      } else { write(localStorage, K.offRoom, null); write(sessionStorage, K.offSess, null); }
    },
    /** "이어서 플레이" 가능 여부 */
    hasResume(mode) {
      if (mode === 'live') { const c = read(localStorage, K.liveLast, null); const all = read(localStorage, K.live, {}); return !!(c && all[c] && (all[c].token || all[c].admin)); }
      return !!read(localStorage, K.offRoom, null);
    },
  };
})(window.S9 = window.S9 || {});
