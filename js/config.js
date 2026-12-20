/* ============================================================================
 * SECRET 9 — 설정 (js/config.js) · tools/deploy.sh 가 생성
 * anon(public) 키만 포함한다. service_role 키는 절대 넣지 않는다.
 * 모든 테이블은 RLS 로 막혀 있고 게임 로직은 서버 함수(s9_call)에서만 실행된다.
 * ========================================================================== */
window.S9_CONFIG = {
  SUPABASE_URL: 'https://stfsuoelwpdqedfmkqlc.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN0ZnN1b2Vsd3BkcWVkZm1rcWxjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3NzU0MDUsImV4cCI6MjExMzM1MTQwNX0.V9UK4IHPjZfZrD-1XZOqJeJeje223ZzvgFso-b5xbiQ',
  /** QR 코드에 넣을 참가 주소 */
  PUBLIC_URL: 'https://kimsuckhyun.github.io/secret9/',
  /** 실시간 연결이 없을 때 상태를 다시 불러오는 주기 (ms) */
  POLL_MS: 15000,
};
