#!/usr/bin/env bash
# SECRET 9 — local Supabase-like stack: Postgres 15 (+ all SQL loaded) and PostgREST.
#
#   tools/local-stack.sh start    # start (or restart from scratch) → POST http://localhost:3001/rpc/s9_call
#   tools/local-stack.sh verify   # smoke test through HTTP (create_room, join, recover lockout, grants, debug_now off)
#   tools/local-stack.sh status
#   tools/local-stack.sh stop     # remove both containers and the network (all data is discarded)
#
# Containers: s9-local-db (postgres:15, also on 127.0.0.1:${S9_PG_PORT:-54329}), s9-local-api (postgrest/postgrest).
# The database is loaded exactly like production: schema → policies → functions → seed,
# with s9.allow_debug_now OFF (p.debug_now is ignored).
# PostgREST runs as `authenticator`, switching to role `anon` for every request (PGRST_DB_ANON_ROLE=anon).
# A local-only JWT secret is configured so that requests carrying `Authorization: Bearer <anon key>`
# (like the frontend sends) work too; `start` prints a matching anon key. Not for production use.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NET=s9-local-net
PG=s9-local-db
API=s9-local-api
API_PORT="${S9_API_PORT:-3001}"
PG_PORT="${S9_PG_PORT:-54329}"
POSTGREST_IMAGE="${S9_POSTGREST_IMAGE:-postgrest/postgrest:latest}"
JWT_SECRET="${S9_JWT_SECRET:-s9-local-only-jwt-secret-do-not-use-in-prod-0123456789}"
URL="http://localhost:$API_PORT"

# HS256 JWT {"role":"anon"} signed with JWT_SECRET (node, no dependencies)
anon_key() {
  S="$JWT_SECRET" node -e '
    const c = require("crypto"); const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const h = b({ alg: "HS256", typ: "JWT" }), p = b({ role: "anon", iss: "s9-local", iat: 1767225600, exp: 2082758400 });
    process.stdout.write(h + "." + p + "." + c.createHmac("sha256", process.env.S).update(h + "." + p).digest("base64url"));'
}

stop() {
  docker rm -f "$API" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  echo "[local-stack] stopped"
}

start() {
  command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
  command -v node >/dev/null || { echo "node is required" >&2; exit 1; }
  stop >/dev/null
  docker network create "$NET" >/dev/null
  "$HERE/sql-test/bootstrap.sh" "$PG" --network "$NET" --port "$PG_PORT"   # NO --debug-now
  docker run -d --name "$API" --network "$NET" -p "127.0.0.1:$API_PORT:3000" \
    -e PGRST_DB_URI="postgres://authenticator:authenticator_local_only@$PG:5432/postgres" \
    -e PGRST_DB_ANON_ROLE=anon \
    -e PGRST_DB_SCHEMAS=public \
    -e PGRST_JWT_SECRET="$JWT_SECRET" \
    -e PGRST_SERVER_PORT=3000 \
    "$POSTGREST_IMAGE" >/dev/null
  for i in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "$URL/" || true)"
    [ "$code" = 200 ] && break
    sleep 1
    [ "$i" = 60 ] && { echo "PostgREST did not become ready" >&2; docker logs "$API" 2>&1 | tail -20 >&2; exit 1; }
  done
  echo "[local-stack] up"
  echo "  RPC      : POST $URL/rpc/s9_call   body: {\"p\": {\"op\": ...}}"
  echo "  Postgres : postgres://postgres:postgres_local_only@127.0.0.1:$PG_PORT/postgres"
  echo "  anon key : $(anon_key)"
  echo "  stop     : $0 stop"
}

status() {
  docker ps -a --filter "name=^/s9-local-" --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
}

verify() {
  # plain curl first (as required): create_room through PostgREST as anon
  echo "curl → $(curl -s -X POST "$URL/rpc/s9_call" -H 'Content-Type: application/json' \
    -d '{"p":{"op":"create_room","name":"curl 확인","admin_password":"curl1234"}}')"
  node - "$URL" "$(anon_key)" <<'EOF'
const [url, key] = process.argv.slice(2);
let fails = 0;
const ok = (name, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ← ' + info}`); if (!cond) fails++; };
const rpc = async (p, auth) => {
  const r = await fetch(url + '/rpc/s9_call', { method: 'POST', body: JSON.stringify({ p }),
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth ? { apikey: key, Authorization: 'Bearer ' + key } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const t0 = Date.now();
const c = await rpc({ op: 'create_room', name: '로컬 확인', admin_password: 'local1234', debug_now: 0 });
ok('create_room → 200 {ok, room, admin}', c.status === 200 && c.body.ok === true && /^[A-HJ-NP-Z2-9]{6}$/.test(c.body.room) && /^[0-9a-f]{40}$/.test(c.body.admin), JSON.stringify(c));
const room = c.body.room;
const s = await rpc({ op: 'state', room }, true);
ok('state with Bearer anon key → guest view', s.status === 200 && s.body.role === 'guest' && s.body.room.code === room, JSON.stringify(s).slice(0, 200));
ok('debug_now ignored (allow_debug_now off)', Math.abs(s.body.room.created_at - t0) < 60000, s.body.room.created_at);
const e = await rpc({ op: 'state', room: 'ZZZZZZ' });
ok('error → HTTP 400 {message}', e.status === 400 && e.body.message === '존재하지 않는 작전 코드입니다.', JSON.stringify(e));
const j = await rpc({ op: 'join', room, nickname: '확인요원', avatar: 'a1' });
ok('join', j.status === 200 && j.body.ok && /^\d{6}$/.test(j.body.recovery_code), JSON.stringify(j));
const wrong = j.body.recovery_code === '000000' ? '111111' : '000000';
let soft = true;
for (let k = 0; k < 5; k++) {
  const w = await rpc({ op: 'recover', room, nickname: '확인요원', recovery_code: wrong });
  soft = soft && w.status === 400 && w.body.message === '닉네임 또는 인증 코드가 올바르지 않습니다.';
}
ok('recover: wrong code → HTTP 400 {message} (×5)', soft);
const l = await rpc({ op: 'recover', room, nickname: '확인요원', recovery_code: j.body.recovery_code });
ok('recover: failed attempts are committed → 6th try locked', l.status === 400 && l.body.message === '인증 시도가 너무 많습니다. 잠시 후 다시 시도하세요.', JSON.stringify(l));
const sig = await fetch(`${url}/s9_signals?room_code=eq.${room}&select=room_code,version,status`);
const sigb = await sig.json();
ok('GET /s9_signals readable by anon', sig.status === 200 && sigb.length === 1 && sigb[0].version >= 1, JSON.stringify(sigb));
for (const t of ['s9_players', 's9_rooms', 's9_player_missions']) {
  const r = await fetch(`${url}/${t}?limit=1`);
  ok(`GET /${t} denied`, r.status === 401 || r.status === 403, r.status);
}
const f = await fetch(url + '/rpc/s9_compute_results', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
ok('internal functions not callable', f.status >= 400, f.status);
process.exit(fails ? 1 : 0);
EOF
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  verify) verify ;;
  restart) stop; start ;;
  *) echo "usage: $0 start|verify|status|stop|restart" >&2; exit 2 ;;
esac
