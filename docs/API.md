# SECRET 9 — 서버 API · 게임 규칙 계약서 (v1)

두 구현이 이 문서를 똑같이 따른다.

- **실시간 모드**: `supabase/functions.sql` 의 PostgreSQL 함수 `s9_call(p jsonb) returns jsonb`
- **오프라인 모드**: `js/engine.js` 의 `S9Engine.call(db, p)` (LocalStorage)

프론트엔드는 어느 쪽이든 **같은 요청 → 같은 모양의 JSON** 을 받는다고 가정한다.
키 이름은 전부 snake_case. 시각은 전부 **epoch 밀리초(정수)**.

---

## 0. 전송 방식

| 모드 | 호출 |
|---|---|
| 실시간 | `POST {SUPABASE_URL}/rest/v1/rpc/s9_call` 본문 `{"p": {...}}`, 헤더 `apikey`, `Authorization: Bearer <anon key>` |
| 오프라인 | `S9Engine.call(localDb, p)` (동기 함수, 같은 JSON 반환) |

- 성공: `{"ok": true, ...}`
- 실패: SQL은 `RAISE EXCEPTION '<한국어 메시지>' USING ERRCODE = 'P0001'`.
  PostgREST 응답 `{"message": "..."}` 를 클라이언트가 그대로 보여 준다.
  JS 엔진은 `throw new S9Error('<한국어 메시지>')`.
- `p.op` 로 동작을 고른다. 공통 인자:
  - `room` — 6자리 방 코드. 대문자, 문자 집합 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. 입력은 trim + 대문자화.
  - `token` — 참가자 세션 토큰 (원문). 서버는 sha256 hex만 저장한다.
  - `admin` — 관리자 세션 토큰 (원문). 서버는 sha256 hex만 저장한다.
- **모든 호출은 처리 전에 `tick(room, now)` 를 실행한다** (아래 4장).
- 상태를 바꾸는 호출은 끝에 `s9_signals.version` 을 +1 한다 (Realtime 알림용).
  `state` 호출의 `last_seen` 갱신만으로는 올리지 않는다.

## 1. 방 상태 (rooms.status)

| 상태 | 의미 | 할 수 있는 것 |
|---|---|---|
| `LOBBY` | 참가자 모집 | join, set_ready, kick, 설정·미션 편집, `admin_lock` (인원 4명 이상, 전원 준비 완료일 때만) → READY |
| `READY` | 게임 시작 대기 (참가 마감) | `admin_unlock` → LOBBY, `admin_start` → ACTIVE, kick (4명 미만이 되면 LOBBY로), 설정·미션 편집 |
| `ACTIVE` | 미션 수행 중 | 참가자 행동, 돌발 미션, `admin_end`, `admin_extend` |
| `REVIEW` | 게임 종료 및 판정 | 판정, `admin_finalize` → FINISHED |
| `FINISHED` | 최종 결과 공개 | 결과 조회, `admin_reset` → LOBBY |

인원은 4~20명. 게임이 시작되면 참가자 추가·제거는 불가.

## 2. 데이터 (원본)

`data/missions.json`, `data/roles.json`, `data/emergency_missions.json`, `data/words.json` 이 원본이다.
`supabase/seed.sql` 에 그대로 들어가고, 오프라인 HTML 에도 내장된다.

- **미션** `{code, difficulty(1|2|3), points(100|200|300), content, needs_target, min_people, category, keyword, tags[], consent, word_type(null|"word"|"phrase"), active}`
  - 태그: `food` 음식·간식, `song` 노래, `photo` 사진, `touch` 신체 접촉. `touch` 이면 `consent=true` (상대방 동의 전제).
  - `min_people` = 필요한 **다른** 참가자 수.
- **직업** `{key, name, en, uses, kind, desc}`. `kind` 값:
  - `player` — 다른 참가자 1명 지정
  - `mission` — 내 미션 1개 지정
  - `none` — 대상 없음
  - `auto` — 자동 발동, 직접 사용 불가
- **돌발 미션** `{code, content, limit_min, reward(50), needs_target, min_people, tags[], consent, active}`
- **단어** `{word: [...], phrase: [...]}` — `word_type` 미션에 배정 시 하나를 골라 `word` 로 붙인다.

방을 만들 때 미션 원본을 **방 전용 미션 풀**로 복사한다 (`room_missions`).
관리자는 LOBBY/READY 에서 이 풀을 추가·수정·삭제·켜기/끄기 할 수 있다.

## 3. 방 설정 (`settings`)

```
max_players      4..20   (기본 9)
duration_min     30..2880 (기본 180)  — end_at 이 없을 때 사용
end_at           epoch ms | null      — 지정 종료 시각 (시작 시점보다 10분 이상 뒤여야 사용, 아니면 duration_min)
mission_count    1..6    (기본 3)     — 난이도는 [1,2,3,1,2,3]의 앞에서부터 개수만큼
snipes           0..10   (기본 2)
swaps            0..5    (기본 1)
emergency_on     bool    (기본 true)
emergency_count  0..10   (기본 3)
emergency_auto   bool    (기본 true)  — true면 시간에 맞춰 자동 발동, false면 관리자 수동 발동만
jobs_on          bool    (기본 true)
admin_plays      bool    (기본 true)  — 생성 후 변경 불가
ctx              {food, song, photo, touch: bool} (기본 전부 true) — false 인 태그를 가진 미션/돌발 미션 제외
```

## 4. tick(room, now) — 모든 호출 앞에서 실행

`status = ACTIVE` 일 때만 아래를 처리한다.

1. **돌발 미션 마감 처리**
   - `ACTIVE` 돌발 이벤트 중 `ends_at <= now` 인 것 → `CLOSED`.
   - 마감 시각이 지난 참가 행은 `IN_PROGRESS` → `EXPIRED`. 참가 행마다 `ends_at` 이 따로 있다.
   - 이벤트의 `ends_at` 은 참가 행 `ends_at` 의 최댓값이다.
2. **돌발 미션 자동 발동**: 아래 조건을 모두 만족하면 `seq` 가 가장 작은 이벤트를 발동한다 (5.7).
   - `ACTIVE` 이벤트가 없다.
   - `SCHEDULED` 이벤트 중 `scheduled_at` 이 null 이 아니고 `<= now` 인 것이 있다.
   - `now < rooms.ends_at`
3. **종료 경고**: 남은 시간이 30분 이하, 10분 이하가 될 때 notice 를 **각 1회** 남긴다.
   - kind `warning`, 문구 `작전 종료 30분 전`, `작전 종료 10분 전`
4. **게임 종료**: `now >= rooms.ends_at` 이면 게임 종료 처리 (5.9).

## 5. 동작 명세

### 5.1 방·인증

| op | 입력 | 결과 | 규칙 |
|---|---|---|---|
| `create_room` | `name`(1..30), `admin_password`(4..30), `settings` | `{room, admin}` | 코드 6자리 랜덤 (충돌 시 재시도). 미션 풀 복사. 관리자 비밀번호는 해시 저장 (SQL: pgcrypto `crypt(...gen_salt('bf'))`). notice kind `system` `작전 개설`. |
| `admin_login` | `room`, `password` | `{admin}` | 새 관리자 토큰 발급 (이전 토큰 무효). 비밀번호가 틀리면 `관리자 인증에 실패했습니다.` |
| `join` | `room`, `nickname`(1..12, trim), `avatar`(`a1`..`a12`), 선택 `admin` | `{token, recovery_code, player_id}` | 아래 참고 |
| `recover` | `room`, `nickname`, `recovery_code` | `{token, player_id}` | 아래 참고 |
| `state` | `room`, 선택 `token`/`admin`, `as`(`player`\|`admin`) | 뷰 (6장) | 요청자 `last_seen=now` |

- **join**
  - LOBBY 에서만 가능. 아니면 `참가 모집이 마감되었습니다.`
  - 인원이 찼으면 `정원이 가득 찼습니다.`
  - 닉네임은 공백 정리 후 대소문자 무시로 중복 금지 → `이미 사용 중인 닉네임입니다.`
  - 유효한 `admin` 토큰과 함께 오면 `is_admin=true`. 관리자 플레이어는 1명만, 그리고 `admin_plays=true` 일 때만.
  - `recovery_code` 는 숫자 6자리, 해시로 저장.
  - log `요원 등록 완료`.
- **recover**
  - 성공하면 새 토큰을 발급한다 (이전 토큰 무효).
  - 5회 실패하면 10분 잠금 → `인증 시도가 너무 많습니다. 잠시 후 다시 시도하세요.`

### 5.2 참가자 동작 (token 필요)

공통 규칙:
- 토큰이 틀리면 `인증 정보가 올바르지 않습니다.`
- 상태 조건이 맞지 않으면 아래 각 동작에 적힌 메시지를 쓴다. 기본 메시지는 `지금은 할 수 없는 작전입니다.`
- 참가자 행 단위로 잠근 뒤 처리한다 (SQL: `FOR UPDATE`). 동시 요청이 겹쳐도 차감은 정확히 1번만 일어난다.

| op | 입력 | 규칙 |
|---|---|---|
| `set_ready` | `ready` bool | LOBBY 에서만. |
| `seen_intro` | — | `intro_seen=true` (요원 발급 연출을 다시 보지 않게). |
| `open_mission` | `pm_id` | ACTIVE, 내 미션, `ASSIGNED` → `IN_PROGRESS`, `opened_at=now`. 그 외 상태면 아무것도 바꾸지 않고 성공. |
| `report_mission` | `pm_id`, `content`(1..500), `performed_at`(ms, 없으면 now), `related`(player_id[]), `witness`(player_id\|null), `photo`(dataURL\|null) | ACTIVE, 내 미션, 상태 `ASSIGNED`/`IN_PROGRESS` 만. `performed_at` 은 `[started_at-60s, now+60s]` 범위로 보정. `related`/`witness` 는 같은 방의 다른 참가자만. `photo` 는 `data:image/` 로 시작, 길이 ≤ 400000. → `SUBMITTED`, `submitted_at=now`. log `미션 #N 성공 보고`. |
| `replace_mission` | `pm_id` | ACTIVE, `swaps_left>0` 아니면 `미션 교체권이 없습니다.` 대상 상태 `ASSIGNED`/`IN_PROGRESS`. 더블 요원·유령 지정 미션이면 `특수 능력이 적용된 미션은 교체할 수 없습니다.` 새 미션 = **같은 난이도**, 배정 가능 풀(7장), 이 참가자가 **한 번이라도 받은 미션 코드 제외**, 7장의 점수로 선택. 후보가 없으면 `교체 가능한 미션이 없습니다.` (교체권 소모 안 함). 기존 행 → `REPLACED`, `replaced_at=now`. 새 행 = 같은 slot, `ASSIGNED`. `swaps_left-1`. log. |
| `snipe` | `target`, `suspicious`(1..300), `guess`(1..300), `evidence`(0..300), `request_id` | ACTIVE 아니면 `게임이 종료되어 저격할 수 없습니다.`(REVIEW 이후) / 기본 메시지. 자기 자신이면 `자기 자신은 저격할 수 없습니다.` 같은 `request_id` 가 이미 있으면 **이전 결과를 그대로 반환하고 아무것도 차감하지 않음**. `snipes_left>0` 아니면 `남은 저격권이 없습니다.` → 저격 기록, `snipes_left-1`. log `AGENT xxx 저격 제출`. 결과는 공개하지 않는다. |
| `use_skill` | `target`(player_id) 또는 `pm_id`, `request_id` | 아래 8장. 같은 `request_id` 재요청은 이전 결과 반환. |
| `report_emergency` | `ep_id`, `content`(1..300) | ACTIVE. 내 참가 행이 `IN_PROGRESS` 이고 `now < ends_at` 이어야 함. 아니면 `제한 시간이 종료되었습니다.` → `SUBMITTED`. log. |
| `photo` | `pm_id` | 사진 dataURL 반환 `{photo}`. 본인 / 전체 열람 관리자 / FINISHED 이후 누구나. |

### 5.3 관리자 동작 (admin 필요)

공통 규칙:
- 관리자 토큰이 틀리면 `관리자 권한이 없습니다.`
- **열람 제한 관리자** = `admin_plays=true` 이고 상태가 LOBBY/READY/ACTIVE 인 관리자. 이 관리자는 비밀 정보를 받지 않는다 (6.3).

| op | 입력 | 규칙 |
|---|---|---|
| `admin_lock` | — | LOBBY → READY. 4명 미만이면 `최소 4명이 필요합니다.` 미준비자가 있으면 `모든 요원이 준비 완료해야 합니다.` |
| `admin_unlock` | — | READY → LOBBY |
| `admin_kick` | `player_id` | LOBBY/READY 에서만. READY 에서 4명 미만이 되면 LOBBY 로. |
| `admin_settings` | `settings`(부분) | LOBBY/READY. `max_players` 는 현재 인원보다 작게 할 수 없다. `admin_plays` 는 무시. |
| `admin_mission_upsert` | `mission` `{id?, difficulty, content, needs_target, min_people, tags[], keyword, active}` | LOBBY/READY. 새 미션이면 코드 `C01`, `C02`… 자동 부여, `points = difficulty*100`, `category='custom'`, `consent = tags 에 touch 포함`. |
| `admin_mission_delete` | `id` | LOBBY/READY |
| `admin_start` | — | READY 에서만 (아니면 `참가 마감 후 시작할 수 있습니다.`). 7장 알고리즘. |
| `admin_emergency` | — | ACTIVE. `emergency_on` 이 아니면 `돌발 미션이 꺼져 있습니다.` 진행 중이면 `이미 돌발 미션이 진행 중입니다.` 남은 `SCHEDULED` 가 없으면 `남은 돌발 미션이 없습니다.` → `seq` 가 가장 작은 SCHEDULED 를 즉시 발동 (`triggered_by='admin'`). |
| `admin_end` | — | ACTIVE → 게임 종료 처리 (5.9) |
| `admin_extend` | `minutes`(-120..600, 0 제외) | ACTIVE. `ends_at += minutes`. 결과가 now+1분보다 이르면 거부. 30/10분 경고 플래그 재설정. |
| `admin_judge_mission` | `pm_id`, `approve` bool | REVIEW (열람 제한이 아닌 관리자는 ACTIVE 에서도 가능). 상태 `SUBMITTED`/`APPROVED`/`REJECTED` 만 → `APPROVED`/`REJECTED`. |
| `admin_judge_emergency` | `ep_id`, `approve` | 같은 조건, 돌발 참가 행 대상 |
| `admin_judge_snipe` | `snipe_id`, `matched_pm_id`(uuid\|null) | REVIEW 에서만. 아래 참고. |
| `admin_approve_all` | — | REVIEW (또는 위 조건). 모든 `SUBMITTED` 기본/돌발 미션 → `APPROVED`. 결과 `{approved_missions, approved_emergencies}` |
| `admin_finalize` | — | REVIEW. 미판정 성공 보고, 미판정 돌발 보고, 미판정 저격이 남아 있으면 `판정이 끝나지 않았습니다 (미션 a · 돌발 b · 저격 c)`. 10장 점수 계산 → `results` 저장 → FINISHED. |
| `admin_reset` | `password` | 비밀번호 재인증 (틀리면 `관리자 인증에 실패했습니다.`). 아래 참고. |
| `admin_export` | — | 열람 제한이 아닌 관리자. 전체 데이터를 JSON 으로 반환 (토큰·해시·사진 제외). |

- **admin_judge_snipe** 규칙
  - `matched_pm_id` 는 저격 대상의 미션이어야 한다.
  - 저격 시각에 유효한 미션이어야 한다: `assigned_at <= 저격.created_at` 이고, `replaced_at` 이 null 이거나 저격 시각보다 늦다.
    아니면 `저격 시점에 유효한 미션이 아닙니다.`
  - 같은 저격자의 다른 저격이 이미 같은 미션에 매칭됐으면 `같은 미션에 대한 중복 저격입니다.`
  - null 이면 불일치 (MISS).
  - 판정 기준: 저격 내용이 실제 미션의 핵심 행동·조건과 일치해야 성공이다.
    단순히 "이상한 행동" 같은 포괄적 추리는 인정하지 않는다.
- **admin_reset**
  - 게임 데이터를 모두 삭제한다: 타깃, 배정 미션, 저격, 능력, 돌발, 점수, 결과, 로그, 알림.
  - 참가자는 유지하되 `ready=false`, 코드·직업·토큰 수치를 초기화한다.
  - LOBBY 로 돌아간다.

### 5.7 돌발 미션 발동 (자동·수동 공통)

1. 이벤트를 `ACTIVE` 로 바꾸고 `started_at=now`, `triggered_by` 에 `auto`/`admin` 을 적는다.
2. 게임 참가자 각각에게 돌발 미션 1개를 고른다.
   - 해당 참가자에게 `prophecy_code`(예언자)가 있으면 그 미션을 쓰고 `prophecy_code` 를 비운다.
   - 없으면 배정 가능 돌발 풀에서 고른다. 배정 가능 조건: `active`, `min_people <= n-1`, ctx 태그 허용.
   - 점수 = `(이 참가자가 이전 돌발에서 받은 코드면 100) + (이번 이벤트에서 이미 다른 사람이 받은 코드면 10) + random*5`. 최솟값 선택.
   - → 참가자별로 서로 다른 지령이 기본.
3. 참가 행: `ends_at = now + limit_min*60000`, `IN_PROGRESS`, `reward` 복사.
4. 이벤트 `ends_at` = 참가 행 `ends_at` 의 최댓값.
5. notice kind `emergency`, 문구 `긴급 지령 #<seq> 발령`. 각 참가자 log.

### 5.9 게임 종료 처리

1. ACTIVE 돌발 이벤트 → `CLOSED`, 남은 `IN_PROGRESS` 참가 행 → `EXPIRED`.
2. 아직 발동하지 않은 `SCHEDULED` 이벤트 → `CANCELLED`.
3. 기본 미션 `ASSIGNED`/`IN_PROGRESS` → `EXPIRED`.
4. `ended_at=now`, status REVIEW. notice kind `phase` `작전 종료 — 판정 단계`.

## 6. state 뷰 (응답 모양)

```jsonc
{
  "ok": true,
  "server_now": 0,            // ms
  "room": {
    "code": "K7Q2MX", "name": "…", "status": "ACTIVE",
    "created_at": 0, "started_at": 0|null, "ends_at": 0|null, "ended_at": 0|null,
    "settings": { /* 3장 전체 */ }
  },
  "roster": [ { "id": "uuid", "nickname": "…", "avatar": "a3", "ready": true,
                "is_admin": false, "agent_code": "007"|null, "online": true } ],
                // online = now - last_seen < 75000, joined_at 순
  "notices": [ { "at": 0, "kind": "system|emergency|warning|phase", "text": "…" } ], // 최근 30개, 오래된 것부터
  "emergency": null | { "id": "uuid", "seq": 1, "started_at": 0, "ends_at": 0 },   // 진행 중 이벤트 (공개 정보)
  "emergency_used": 0,        // 발동된(ACTIVE/CLOSED) 이벤트 수
  "emergency_total": 3,       // emergency_on ? emergency_count : 0
  "role": "player" | "admin" | "guest",
  "me": null | Me,            // role=player
  "admin": null | Admin,      // role=admin
  "results": null | Results   // status=FINISHED 일 때 모든 역할에 제공
}
```

`as` 와 토큰 조합으로 role 이 정해진다:
- `as="admin"` + 유효한 admin → `admin`
- 그렇지 않고 유효한 token → `player`
- 그렇지 않고 유효한 admin → `admin`
- 그 외 → `guest`

### 6.1 Me

```jsonc
{
  "id": "uuid", "nickname": "윤경", "avatar": "a1", "agent_code": "007"|null,
  "security_level": 9, "is_admin": false, "ready": true, "intro_seen": false,
  "job": null | { "key": "DETECTIVE", "name": "탐정", "en": "DETECTIVE", "desc": "…",
                  "kind": "player|mission|none|auto", "uses_left": 1, "max_uses": 1 },
  "target": null | { "id": "uuid", "agent_code": "003", "nickname": "…", "avatar": "a5" },
  "snipes_left": 2, "swaps_left": 1,
  "missions": [ MissionCard ],                    // 이 참가자의 모든 행 (REPLACED 포함), slot ASC, assigned_at ASC
  "snipes": [ { "id", "target_id", "suspicious", "guess", "evidence", "created_at" } ],  // 결과 없음
  "skill_logs": [ { "at": 0, "text": "…" } ],     // 내가 쓴 능력 결과 문장
  "emergency": null | EmergencyCard,              // 현재 진행 중인 내 지령
  "emergency_history": [ EmergencyCard ],         // 지난 지령 (현재 것 제외)
  "prophecy": null | { "content": "…", "limit_min": 5, "reward": 50 },
  "log": [ { "at": 0, "kind": "…", "text": "…" } ],  // 최근 200개, 오래된 것부터
  "score": { "approved": 0, "pending": 0 }
  // approved = APPROVED 기본 미션 points 합 (저격·능력 미반영)
  // pending  = SUBMITTED points 합
}
```

**MissionCard**

```jsonc
{
  "id": "uuid", "slot": 1, "code": "M02", "difficulty": 2, "points": 200,
  "content": "타깃에게 가위바위보를 먼저 제안받기",
  "needs_target": true, "consent": false, "word": null|"펭귄",
  "status": "ASSIGNED|IN_PROGRESS|SUBMITTED|APPROVED|REJECTED|EXPIRED|REPLACED",
  "assigned_at": 0, "opened_at": 0|null, "replaced_at": 0|null,
  "report": null | { "content", "performed_at", "related": ["uuid"], "witness": "uuid"|null,
                     "has_photo": false, "submitted_at" },
  "double": false, "ghost": false   // 본인 능력 표시용
}
```

- EXPOSED 는 최종 공개(Results) 에서만 쓰는 상태다. 게임 중 뷰에는 나오지 않는다.

**EmergencyCard**

```jsonc
{ "id": "ep uuid", "event_id": "uuid", "seq": 1, "code": "U03", "content": "…", "reward": 50,
  "needs_target": true, "started_at": 0, "ends_at": 0,
  "status": "IN_PROGRESS|SUBMITTED|APPROVED|REJECTED|EXPIRED",
  "report": null | { "content", "submitted_at" } }
```

### 6.2 Admin

```jsonc
{
  "full": true,          // 열람 제한이 아니면 true
  "stats": {
    "players": 9, "ready": 9, "online": 8,
    "missions_total": 27,      // REPLACED 제외 배정 수
    "missions_reported": 5,    // SUBMITTED+APPROVED+REJECTED
    "missions_in_progress": 10,// IN_PROGRESS
    "missions_unopened": 12,   // ASSIGNED
    "completion_rate": 0.185,  // reported/total (0이면 0)
    "snipes_total": 3, "skills_used": 2,
    "emergency": null | { "seq": 1, "participants": 9, "submitted": 3, "ends_at": 0 },
    "remaining_ms": 0|null,    // ACTIVE 일 때 ends_at-now
    "pending": { "missions": 0, "emergencies": 0, "snipes": 0 }  // 미판정 수 (항상 제공)
  },
  "missions_pool": null | [ PoolMission ],  // LOBBY/READY 에서만 (열람 제한이어도 제공)
  "players": null | [ AdminPlayer ],        // full 일 때만
  "snipes": null | [ AdminSnipe ],          // full 일 때만, created_at ASC
  "emergencies": null | [ AdminEmergency ]  // full 일 때만, seq ASC
}
```

- **PoolMission**: `{id, code, difficulty, points, content, needs_target, min_people, category, keyword, tags, consent, word_type, active}`
- **AdminPlayer**:

  ```jsonc
  { "id", "nickname", "avatar", "agent_code", "is_admin", "ready", "online",
    "job": null|{key,name,en}, "job_uses_left", "target_id", "snipes_left", "swaps_left",
    "missions": [MissionCard + {"nullified": bool, "ghost_at": ms|null}],
    "skill_logs": [{at,text}], "log": [{at,kind,text}] }
  ```

- **AdminSnipe**: `{id, sniper_id, target_id, suspicious, guess, evidence, created_at, judged, matched_pm_id}`
- **AdminEmergency**:

  ```jsonc
  { "id", "seq", "status": "SCHEDULED|ACTIVE|CLOSED|CANCELLED", "scheduled_at", "started_at", "ends_at",
    "triggered_by",
    "participants": [ { "id", "player_id", "code", "content", "reward", "ends_at", "status", "report" } ] }
  ```

### 6.3 비밀 정보 차단 규칙 (서버에서 보장)

- 참가자는 **자기 데이터만** 받는다: 미션, 직업, 타깃, 저격, 능력, 돌발 지령, 로그.
  - 다른 참가자에 대해서는 `roster` 공개 정보만 받는다.
  - 예외: 능력 결과 문장으로 알게 된 정보 (탐정 키워드).
- 열람 제한 관리자 (관리자가 플레이어로 참가한 경우, 종료 전)
  - `players`, `snipes`, `emergencies` 가 null 이다.
  - 판정 동작 (`admin_judge_*`, `admin_approve_all`) 은 REVIEW 부터 가능하다.
  - `admin_export` 와 다른 참가자 `photo` 는 종료 후(REVIEW 부터) 가능하다 ("열람 제한" 이 풀리는 시점).
- 점수·순위는 FINISHED 전에는 누구에게도 주지 않는다. `Me.score` 의 승인·대기 점수만 예외.
- 테이블 직접 접근은 RLS 로 전부 막고, `s9_signals` (room_id, version, status) 만 읽기를 허용한다. (`s9_signals` 에는 Realtime 필터용 `room_code` 컬럼도 있다.)

### 6.4 Results (FINISHED)

```jsonc
{
  "computed_at": 0,
  "ranking": [ { "player_id", "nickname", "avatar", "agent_code", "rank", "total",
                 "breakdown": { "mission": 0, "double": 0, "emergency": 0, "snipe": 0, "thief": 0 },
                 "success_count": 0, "hard_success": 0, "snipe_hits": 0, "snipe_misses": 0,
                 "times_sniped": 0, "emergency_success": 0, "skill_net": 0,
                 "job": null|{key,name,en}, "target_id" } ],   // rank ASC, 같은 rank 는 agent_code ASC
  "missions": [ { "player_id", "slot", "code", "difficulty", "content", "word",
                  "final": "SUCCESS|REJECTED|EXPOSED|NULLIFIED|EXPIRED|REPLACED",
                  "points": 0,                // 최종 반영된 기본 미션 점수 (더블 보너스 제외)
                  "double": false, "exposed_by": null|player_id, "report": null|{content, performed_at} } ],
                  // player 순서 = ranking 의 agent_code ASC, 그 안에서 slot ASC, assigned_at ASC
  "chain": [ player_id ],     // 타깃 순환 순서: chain[i] 의 타깃 = chain[i+1], 마지막 → chain[0]
  "snipes": [ { "id", "sniper_id", "target_id", "suspicious", "guess", "evidence", "created_at",
                "actual": null|"매칭된 미션 내용",
                "result": "HIT|MISS|BLOCKED_SHIELD|BLOCKED_GHOST|DUPLICATE", "points": 200|-100|0 } ],
                // created_at ASC
  "jobs": [ { "player_id", "job": {key,name,en}|null, "uses": [ {"at", "text"} ] } ],
           // uses 에 자동 효과도 포함: 방패 발동, 도둑 강탈, 암살 효과
  "emergencies": [ { "player_id", "seq", "content", "status", "reward" } ],
  "awards": [ { "key", "title", "desc", "player_ids": [] } ]
}
```

## 7. 시작 알고리즘 (`admin_start`, 하나의 트랜잭션)

n = 참가자 수 (4..20).

1. **요원 코드**: `[1..n]` 을 Fisher–Yates 로 섞어 참가자(joined_at 순)에 배정하고 3자리 0패딩 (`"007"`).
2. **비밀 타깃**: 참가자 목록을 Fisher–Yates 로 섞어 `order` 를 만들고, `target(order[i]) = order[(i+1) % n]` 로 정한다.
   - 결과: 정확히 1명을 노리고, 정확히 1명에게 노려지며, 자기 자신은 타깃이 될 수 없다.
   - `targets` 테이블에 저장한다. 이후 변경하지 않는다.
3. **비밀 직업** (`jobs_on`)
   - 덱 = roles 순서 목록을 Fisher–Yates 로 섞은 것. n 이 9를 넘으면 섞은 덱을 반복해서 이어 붙인다.
   - 섞은 참가자 순서대로 `deck[i]` 를 배정한다. `job_uses_left = role.uses`.
   - `jobs_on=false` 면 job 은 null.
4. `snipes_left = settings.snipes`, `swaps_left = settings.swaps`.
5. **기본 미션**
   - 배정 가능 풀 `E` = 방 미션 풀 중 아래를 모두 만족하는 것:
     - `active`
     - `min_people <= n-1`
     - 모든 태그가 ctx 에서 허용됨
   - 난이도 목록 `D = [1,2,3,1,2,3][:mission_count]`.
   - 난이도마다 `E` 안의 개수가 `D` 에서 그 난이도가 나오는 횟수 이상이어야 한다. 아니면 `「쉬움|보통|어려움」 미션이 부족합니다.`
   - 참가자를 섞은 순서로 돌며 `D` 의 각 난이도에서 1개씩 고른다. 후보 = `E ∩ 난이도` 에서 이미 고른 코드를 뺀 것.
   - 점수 = `global_use[code]*100 + (이 참가자가 이미 가진 category 면 40) + global_cat_use[category]*3 + random*10`. 최솟값 선택.
   - 선택 후 카운터를 증가한다. `word_type` 이 있으면 단어를 랜덤 선택한다.
   - 행: `slot = index+1`, `status=ASSIGNED`, `assigned_at=now`.
   - 결과: 참가자 안에서 중복 없음, 참가자 간 중복 최소화, 같은 category 중복 최소화.
6. **시간**
   - `started_at=now`
   - `ends_at = (end_at && end_at > now+10분) ? end_at : now + duration_min분`
7. **돌발 미션** (`emergency_on && emergency_count>0`)
   - K = `emergency_count` 개의 이벤트를 만든다.
   - 자동(`emergency_auto`)이면 `scheduled_at_i = started_at + span*(0.15 + 0.70*(i + random)/K)` (i=0..K-1, `span = ends_at-started_at`). 정렬 후 seq 1..K.
   - 수동이면 `scheduled_at=null`.
   - 상태는 `SCHEDULED`.
8. status ACTIVE, notice kind `phase` `작전 개시`. 각 참가자 log `요원 코드 발급`, `비밀 타깃 배정`, `기본 미션 N개 지급`, `비밀 직업 배정`.

## 8. 특수 능력 (`use_skill`)

공통 규칙:
- ACTIVE 에서만.
- `job` 이 없으면 `비밀 직업이 없습니다.`
- `job_uses_left > 0` 이 아니면 `이미 사용한 능력입니다.` (중복 사용 차단)
- 대상이 필요한데 없으면 `대상을 선택하세요.`
- 성공 시 `uses_left-1`, `skill_logs` 에 `{skill, target_player, target_pm, result_text, request_id}` 저장.
- 응답 `{ok, result: "<결과 문장>"}` (같은 `request_id` 재요청이면 `duplicate: true` 추가). 결과 문장은 본인만 본다. 화면은 이어서 `state` 로 갱신한다.
- 능력 효과와 처리 기록은 FINISHED 전까지 다른 사람에게 숨긴다.

| key | 대상 | 효과 / 결과 문장 |
|---|---|---|
| `ASSASSIN` | 다른 참가자 | 대상의 미션 중 `REPLACED`·`EXPIRED` 가 아니고 아직 무효화되지 않은 것을 **서버가 랜덤**으로 1개 골라 `nullified_by=me`. 후보가 없으면 오류 `무효화할 미션이 없습니다.` 문장: `AGENT xxx의 미션 하나에 암살 표식을 남겼습니다. 결과는 최종 공개 때 반영됩니다.` |
| `DETECTIVE` | 다른 참가자 | 대상의 `ASSIGNED`/`IN_PROGRESS`/`SUBMITTED` 미션 중 랜덤 1개의 keyword. 후보가 없으면 `확인할 미션이 없습니다.` 문장: `AGENT xxx의 미션 키워드: 「<keyword>」` |
| `THIEF` | 다른 참가자 | `thief_target=대상`. 문장: `AGENT xxx를 표적으로 지정했습니다. 결과는 최종 공개 때 반영됩니다.` |
| `SHIELD` | — | 직접 사용 불가: `자동으로 발동되는 능력입니다.` (uses 는 점수 계산 때 소모) |
| `PROPHET` | — | 아직 발동되지 않은 `SCHEDULED` 이벤트가 없으면 `예언할 돌발 미션이 없습니다.` 다음 이벤트용 지령을 5.7 규칙으로 미리 골라 `prophecy_code` 에 저장. 문장: `다음 돌발 미션: 「<content>」 (제한 <limit>분, +<reward>)` |
| `DOUBLE` | 내 미션 | `ASSIGNED`/`IN_PROGRESS` 만 (아니면 `성공 보고 전 미션만 지정할 수 있습니다.`). `is_double=true`. 문장: `미션 #slot 점수 2배 적용 대기` |
| `HACKER` | — | `swaps_left+1`. 문장: `미션 교체권 +1` |
| `SNIPER` | — | `snipes_left+1`. 문장: `저격권 +1` |
| `GHOST` | 내 미션 | 상태가 `REPLACED`·`EXPIRED` 가 아닌 것. `ghost_at=now`. 문장: `미션 #slot 유령 위장 완료` |

## 9. 판정 기준 요약

- 기본 미션 성공 보고는 임시 제출이다. 관리자 승인(`APPROVED`)으로 확정된다.
- 저격 판정은 관리자가 실제 미션과 대조해 결정한다. 일치 미션을 고르거나 불일치(null)로 처리한다.

## 10. 점수 산정 (`admin_finalize`, 결정적)

**점수표**

| 항목 | 점수 |
|---|---|
| 쉬움 / 보통 / 어려움 미션 성공 | +100 / +200 / +300 |
| 저격 성공 | +200 |
| 저격 실패 | -100 |
| 발각된 미션 | 해당 미션 0점 |
| 돌발 미션 성공 | +reward (기본 +50) |
| 특수 능력 | 능력별 |
| 최종 점수 | 음수 허용 |

**처리 순서** (서버가 이 순서로 처리한다)

1. **기본 미션 성공 여부 확정**: REPLACED 가 아닌 행 중 `APPROVED` → 성공 후보. `REJECTED`/`EXPIRED` 는 실패.
2. **돌발 미션 성공 여부 확정**: `APPROVED` → `+reward`.
3. **저격 성공 여부 판정**: 판정된 저격을 `created_at ASC, id ASC` 순으로 처리한다.
   - `matched_pm_id` 가 null → `MISS`.
   - 매칭 미션이 이미 노출됨 → `DUPLICATE` (0점, 최초 유효 저격자만 점수).
4. **방패·유령 방어 처리** (3 과 같은 루프 안에서, 매칭 저격마다 순서대로)
   - 매칭 미션의 `ghost_at <= 저격.created_at` 이고 그 미션의 유령 효과가 아직 미소모 → `BLOCKED_GHOST` (0점, 유령 소모).
   - 대상 직업이 SHIELD 이고 방패 미소모 → `BLOCKED_SHIELD` (0점, 방패 소모, 대상 `job_uses_left=0`).
   - 그 외 → `HIT`: 미션 노출 (`exposed_by = 저격자`).
   - 방패와 유령은 **유효 저격에 대해서만** 소모된다.
5. **발각된 미션 점수 무효화**: 노출된 미션 → final `EXPOSED`, 0점.
6. **암살자 효과 처리**: `nullified_by` 가 있고 노출되지 않은 미션 → final `NULLIFIED`, 0점.
   - 그 외 1단계 성공 후보 → final `SUCCESS`, `points` 획득.
   - `REJECTED`/`EXPIRED` → 0점.
7. **더블 요원 배수 처리**: `is_double` 이고 final `SUCCESS` → `double += points` (×2 효과).
8. **저격 성공·실패 점수 반영**: `HIT` +200, `MISS` -100, 나머지 0.
9. **도둑 점수 처리**: THIEF 사용자마다 (skill 사용 시각 순서).
   - `steal = min(100, max(0, 대상의 mission+double))`. 대상의 기본 미션 점수를 넘겨 가져갈 수 없다.
   - 대상의 `thief -= steal`, 도둑의 `thief += steal`.
   - 대상의 mission+double 은 6~7단계 결과를 쓴다 (도둑끼리 서로 영향을 주지 않는다).
10. **최종 점수 산출 및 순위 결정**
    - `total = mission + double + emergency + snipe + thief`
    - 정렬: total DESC → `success_count` DESC → `snipe_hits` DESC → `hard_success` DESC. 모두 같으면 **같은 순위** (1,1,3 방식).
    - `success_count` = final SUCCESS 기본 미션 수
    - `hard_success` = 그중 difficulty 3 개수
    - `skill_net = double + thief`
- 점수 변동은 `score_events` 에 `(room, player, event_type, ref_id)` 유니크로 저장한다. 같은 이벤트가 중복 지급되지 않는다.
  - event_type: `MISSION`, `DOUBLE`, `EMERGENCY`, `SNIPE_HIT`, `SNIPE_MISS`, `THIEF_GAIN`, `THIEF_LOSS`
- `results` 를 rooms 에 저장한다. 같은 데이터면 몇 번을 계산해도 같은 결과가 나온다 (랜덤 사용 금지).

**특별상** (`awards`, 동점이면 공동 수상, 조건을 만족하는 사람이 없으면 생략)

| key | title | 기준 |
|---|---|---|
| `LEGEND` | 전설의 요원 | 최종 1위 |
| `SHARPSHOOTER` | 명사수상 | 저격 성공(HIT) 최다, 1회 이상 |
| `WRONG_TREE` | 헛다리상 | 저격 실패(MISS) 최다, 1회 이상 |
| `INVISIBLE` | 투명인간상 | 저격당한 횟수(나를 대상으로 한 저격 수) 최소. 게임 전체 저격이 1회 이상일 때만 |
| `PUBLIC_ENEMY` | 공공의 적 | 저격당한 횟수 최다, 1회 이상 |
| `FIRST_RESPONDER` | 긴급 출동상 | 돌발 미션 성공 최다, 1회 이상 |
| `PERFECTIONIST` | 미션 집착상 | 기본 미션 성공 수 최다, 1회 이상 |
| `PLOT_TWIST` | 반전의 주인공 | `skill_net` 최고, 0 초과 |

desc 는 짧은 한 줄 (예: `저격 성공 3회`).
