#!/usr/bin/env bash
# =============================================================================
#  SECRET 9 — 원클릭 배포
#    1) Supabase 프로젝트 생성(또는 재사용) → SQL 4개 적재 → anon 키 조회
#    2) js/config.js 작성 (anon 키만! service_role 키는 절대 사용하지 않음)
#    3) GitHub 저장소 생성 · push → GitHub Pages 켜기
#    4) 배포된 사이트와 서버 함수 동작 확인
#
#  사전 준비 (한 번만):
#    gh auth login                         # GitHub 로그인
#    supabase login                        # Supabase 로그인 (또는 SUPABASE_ACCESS_TOKEN 환경변수)
#  실행:
#    tools/deploy.sh                       # 기본: 프로젝트/저장소 이름 secret9, 서울 리전
#  옵션 환경변수: S9_NAME, S9_REGION(ap-northeast-2), S9_PROJECT_REF(기존 프로젝트 재사용), S9_ORG
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${S9_NAME:-secret9}"
REGION="${S9_REGION:-ap-northeast-2}"
API="https://api.supabase.com/v1"
TOKEN="${SUPABASE_ACCESS_TOKEN:-$(cat ~/.supabase/access-token 2>/dev/null || true)}"
say() { printf '\n\033[1;32m[deploy]\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31m[deploy] %s\033[0m\n' "$*" >&2; exit 1; }
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }
sb() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" "$@"; }

[ -n "$TOKEN" ] || die "Supabase 로그인이 필요합니다: supabase login (또는 SUPABASE_ACCESS_TOKEN)"
gh auth status >/dev/null 2>&1 || die "GitHub 로그인이 필요합니다: gh auth login"

# ---------------------------------------------------------------- Supabase
REF="${S9_PROJECT_REF:-}"
if [ -z "$REF" ]; then
  REF=$(sb "$API/projects" | python3 -c "import sys,json; print(next((p['id'] for p in json.load(sys.stdin) if p.get('name')=='$NAME'), ''))")
fi
if [ -z "$REF" ]; then
  ORG="${S9_ORG:-$(sb "$API/organizations" | json "d[0]['id'] if d else ''")}"
  [ -n "$ORG" ] || die "Supabase 조직(organization)이 없습니다. 대시보드에서 먼저 만들어 주세요."
  PW=$(python3 -c "import secrets,string; print(''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(28)))")
  umask 077; printf '%s\n' "$PW" > ~/.secret9-db-password
  say "Supabase 프로젝트 생성: $NAME ($REGION) — DB 비밀번호는 ~/.secret9-db-password 에 저장"
  RESP=$(sb -X POST "$API/projects" -d "{\"name\":\"$NAME\",\"organization_id\":\"$ORG\",\"db_pass\":\"$PW\",\"region\":\"$REGION\"}")
  REF=$(printf '%s' "$RESP" | json "d.get('id','')" 2>/dev/null || true)
  [ -n "$REF" ] || die "프로젝트 생성 실패: $RESP"
fi
say "프로젝트 ref: $REF — 준비될 때까지 대기"
for i in $(seq 1 90); do
  ST=$(sb "$API/projects/$REF" | json "d.get('status','')" 2>/dev/null || true)
  [ "$ST" = "ACTIVE_HEALTHY" ] && break; printf '.'; sleep 10
done
[ "$ST" = "ACTIVE_HEALTHY" ] || die "프로젝트가 준비되지 않았습니다 (상태: $ST)"
URL="https://$REF.supabase.co"

for f in schema policies functions seed; do
  say "SQL 적재: supabase/$f.sql"
  python3 -c "import json,sys; print(json.dumps({'query': open('supabase/$f.sql', encoding='utf-8').read(), 'read_only': False}))" > /tmp/s9q.$$.json
  CODE=$(curl -sS -o /tmp/s9r.$$ -w '%{http_code}' -X POST "$API/projects/$REF/database/query" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" --data-binary @/tmp/s9q.$$.json)
  rm -f /tmp/s9q.$$.json
  case "$CODE" in 2*) ;; *) cat /tmp/s9r.$$; rm -f /tmp/s9r.$$; die "$f.sql 실행 실패 (HTTP $CODE)";; esac
  rm -f /tmp/s9r.$$
done

KEY=$(sb "$API/projects/$REF/api-keys?reveal=true" | python3 -c "
import sys,json
ks=json.load(sys.stdin)
pick=[k for k in ks if k.get('name')=='anon'] or [k for k in ks if k.get('type')=='publishable']
print(pick[0]['api_key'] if pick else '')")
[ -n "$KEY" ] || die "anon/publishable 키를 찾지 못했습니다."
case "$KEY" in *service_role*|sb_secret_*) die "비공개 키가 선택되었습니다 — 중단";; esac

say "서버 함수 확인 (create_room)"
H=(-H "apikey: $KEY" -H "Content-Type: application/json"); case "$KEY" in eyJ*) H+=(-H "Authorization: Bearer $KEY");; esac
SMOKE=$(curl -sS "${H[@]}" -X POST "$URL/rest/v1/rpc/s9_call" -d '{"p":{"op":"create_room","name":"배포 점검","admin_password":"check-1234"}}')
printf '%s' "$SMOKE" | json "d['room']" >/dev/null 2>&1 || die "서버 함수 호출 실패: $SMOKE"
LEAK=$(curl -sS "${H[@]}" "$URL/rest/v1/s9_player_missions?select=*&limit=1")
printf '%s' "$LEAK" | grep -q '"content"' && die "보안 점검 실패: anon 이 미션 테이블을 읽을 수 있습니다"
say "보안 점검 OK — anon 직접 조회 차단: $(printf '%s' "$LEAK" | head -c 120)"

# ---------------------------------------------------------------- GitHub
OWNER=$(gh api user -q .login)
UID_=$(gh api user -q .id)
PAGES="https://$OWNER.github.io/$NAME/"
say "config.js 작성 → $PAGES"
cat > js/config.js <<EOF
/* ============================================================================
 * SECRET 9 — 설정 (js/config.js) · tools/deploy.sh 가 생성
 * anon(public) 키만 포함한다. service_role 키는 절대 넣지 않는다.
 * 모든 테이블은 RLS 로 막혀 있고 게임 로직은 서버 함수(s9_call)에서만 실행된다.
 * ========================================================================== */
window.S9_CONFIG = {
  SUPABASE_URL: '$URL',
  SUPABASE_ANON_KEY: '$KEY',
  /** QR 코드에 넣을 참가 주소 */
  PUBLIC_URL: '$PAGES',
  /** 실시간 연결이 없을 때 상태를 다시 불러오는 주기 (ms) */
  POLL_MS: 15000,
};
EOF
node tools/build-offline.mjs >/dev/null

gh auth setup-git >/dev/null 2>&1 || true   # git push 가 gh 로그인 정보를 쓰도록
git config user.name "$OWNER"
git config user.email "$UID_+$OWNER@users.noreply.github.com"
git add -A
git diff --cached --quiet || git commit -q -m "Deploy SECRET 9 (Supabase $REF → GitHub Pages)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
if ! gh repo view "$OWNER/$NAME" >/dev/null 2>&1; then
  say "GitHub 저장소 생성: $OWNER/$NAME (public — GitHub Pages 무료 플랜 조건)"
  gh repo create "$NAME" --public --description "SECRET 9 : 아무도 믿지 마라 — MT 비밀 미션 & 저격 심리전 모바일 웹게임" --source . --remote origin --push
else
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$OWNER/$NAME.git"
  git push -u origin main
fi
say "GitHub Pages 켜기"
gh api -X POST "repos/$OWNER/$NAME/pages" -f 'source[branch]=main' -f 'source[path]=/' >/dev/null 2>&1 || true
for i in $(seq 1 60); do
  B=$(gh api "repos/$OWNER/$NAME/pages/builds/latest" -q .status 2>/dev/null || true)
  [ "$B" = "built" ] && break; printf '.'; sleep 5
done
for i in $(seq 1 24); do
  C=$(curl -sS -o /dev/null -w '%{http_code}' "${PAGES}js/config.js" || true)
  [ "$C" = "200" ] && curl -sS "${PAGES}js/config.js" | grep -q "$REF" && break; sleep 5
done
say "완료 🎉"
echo "  사이트      : $PAGES"
echo "  오프라인판  : ${PAGES}SECRET9_OFFLINE.html"
echo "  Supabase    : https://supabase.com/dashboard/project/$REF"
