/* ============================================================================
 * SECRET 9 — 효과음 (js/sound.js)
 * Web Audio API 로 모든 소리를 실시간 합성한다 (음원 파일 없음 → 오프라인 단일 파일에서도 동작).
 * iOS Safari 는 첫 터치 이후에만 소리가 나므로 unlock() 을 터치 이벤트에서 호출한다.
 * ========================================================================== */
(function (S) {
  'use strict';
  let ctx = null, master = null, noiseBuf = null;

  /** AudioContext 생성/재개 (사용자 제스처 안에서 호출) */
  function unlock() {
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
        ctx = new AC(); master = ctx.createGain(); master.gain.value = 0.55; master.connect(ctx.destination);
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === 'suspended') ctx.resume();
    } catch (e) { ctx = null; }
  }

  /** 단일 톤 */
  function tone(f, dur, o) {
    o = o || {}; const t = ctx.currentTime + (o.at || 0);
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const v = o.vol === undefined ? 0.25 : o.vol;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + (o.attack || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.lp) { const f2 = ctx.createBiquadFilter(); f2.type = 'lowpass'; f2.frequency.value = o.lp; node.connect(f2); node = f2; }
    node.connect(g); g.connect(master); osc.start(t); osc.stop(t + dur + 0.02);
  }
  /** 노이즈 버스트 */
  function noise(dur, o) {
    o = o || {}; const t = ctx.currentTime + (o.at || 0);
    const src = ctx.createBufferSource(); src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = o.ftype || 'lowpass'; f.frequency.setValueAtTime(o.f || 2000, t);
    if (o.fto) f.frequency.exponentialRampToValueAtTime(o.fto, t + dur);
    const g = ctx.createGain(); const v = o.vol === undefined ? 0.3 : o.vol;
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(master); src.start(t); src.stop(t + dur + 0.02);
  }

  const SFX = {
    click() { tone(1900, 0.045, { type: 'square', vol: 0.05, to: 1300 }); },
    type() { noise(0.018, { f: 4000, ftype: 'highpass', vol: 0.06 }); },
    tab() { tone(1200, 0.05, { type: 'triangle', vol: 0.08 }); tone(1800, 0.05, { type: 'triangle', vol: 0.06, at: 0.04 }); },
    error() { tone(160, 0.22, { type: 'sawtooth', vol: 0.12, lp: 900 }); tone(120, 0.25, { type: 'sawtooth', vol: 0.1, lp: 800, at: 0.12 }); },
    ping() { tone(1320, 0.6, { vol: 0.12 }); tone(1980, 0.4, { vol: 0.04, at: 0.02 }); },
    /** 잠금 해제: 기계음 + 상승 톤 */
    unlock() { noise(0.05, { f: 1200, vol: 0.25 }); tone(440, 0.09, { type: 'square', vol: 0.06, at: 0.08 }); tone(880, 0.16, { type: 'square', vol: 0.06, at: 0.17 }); noise(0.08, { f: 600, vol: 0.2, at: 0.3 }); },
    /** 기밀문서 개봉 */
    open() { noise(0.5, { f: 600, fto: 3000, ftype: 'bandpass', vol: 0.12 }); tone(220, 0.5, { type: 'triangle', vol: 0.08, at: 0.35, to: 330 }); },
    /** 미션 완료 */
    success() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, { type: 'triangle', vol: 0.14, at: i * 0.08 })); },
    stamp() { noise(0.12, { f: 400, vol: 0.5 }); tone(90, 0.15, { type: 'sine', vol: 0.3 }); },
    /** 조준 (줌 인) */
    scope() { tone(300, 1.1, { type: 'sine', vol: 0.05, to: 1400 }); noise(0.06, { f: 3000, ftype: 'highpass', vol: 0.08, at: 1.05 }); },
    /** 총성 */
    shot() { noise(0.45, { f: 5000, fto: 200, vol: 0.7 }); tone(110, 0.35, { vol: 0.5, to: 40 }); noise(1.2, { f: 900, fto: 120, vol: 0.12, at: 0.08 }); },
    /** 돌발 경보 사이렌 */
    alarm() {
      for (let i = 0; i < 4; i++) { tone(880, 0.32, { type: 'sawtooth', vol: 0.1, lp: 2400, at: i * 0.64 }); tone(660, 0.32, { type: 'sawtooth', vol: 0.1, lp: 2400, at: i * 0.64 + 0.32 }); }
    },
    warn() { tone(740, 0.18, { type: 'square', vol: 0.07 }); tone(740, 0.18, { type: 'square', vol: 0.07, at: 0.26 }); },
    /** 결과 공개용 드럼롤 */
    drumroll() { for (let i = 0; i < 26; i++) noise(0.06, { f: 1400, vol: 0.06 + i * 0.006, at: i * 0.07 }); noise(0.5, { f: 3000, vol: 0.35, at: 1.85 }); tone(80, 0.5, { vol: 0.4, at: 1.85 }); },
    reveal() { tone(392, 0.18, { type: 'triangle', vol: 0.1 }); tone(587, 0.3, { type: 'triangle', vol: 0.1, at: 0.1 }); },
    pop() { noise(0.25, { f: 2500, fto: 300, vol: 0.16 }); },
    /** 우승 팡파레 */
    fanfare() {
      const seq = [[523, 0], [523, 0.14], [523, 0.28], [698, 0.42], [880, 0.78], [784, 1.0], [1047, 1.22]];
      seq.forEach(([f, at], i) => { tone(f, i === seq.length - 1 ? 1.2 : 0.3, { type: 'sawtooth', vol: 0.09, lp: 2600, at }); tone(f / 2, 0.3, { type: 'triangle', vol: 0.06, at }); });
      [523, 659, 784].forEach(f => tone(f, 1.4, { type: 'triangle', vol: 0.07, at: 1.22 }));
    },
  };

  S.sound = {
    unlock,
    /** 효과음 재생. 설정에서 꺼져 있거나 오디오 미지원이면 무시 */
    play(name) {
      if (!S.prefs || !S.prefs.sound) return;
      unlock(); if (!ctx || !SFX[name]) return;
      try { SFX[name](); } catch (e) { }
    },
  };
  // 첫 터치/클릭에서 오디오 잠금 해제 (iOS)
  ['pointerdown', 'touchend', 'keydown'].forEach(ev => window.addEventListener(ev, function once() { if (S.prefs && S.prefs.sound) unlock(); }, { passive: true }));
})(window.S9 = window.S9 || {});
