# SECRET 9 : 아무도 믿지 마라

**▶ 바로 플레이: https://kimsuckhyun.github.io/secret9/** · 오프라인(한 기기) 판: https://kimsuckhyun.github.io/secret9/SECRET9_OFFLINE.html

MT·펜션 여행에서 3시간부터 1박 2일까지 즐기는 **비밀 미션 & 저격 심리전 모바일 웹게임**입니다.
참가자는 비밀 요원이 되어 남몰래 미션을 수행하고, 다른 사람의 미션을 추리해 저격합니다.
사회자가 계속 진행할 필요 없이 앱이 단계를 처리하며, 탈락 없이 누적 점수로 우승자를 정합니다.

- 기본 9명 (4~20명) · 1인당 기본 미션 3개(쉬움·보통·어려움), 비밀 직업 1개, 저격권 2개, 교체권 1개
- 비밀 타깃: Fisher–Yates 셔플 후 원형 사슬로 연결 (전원 1명씩 겨냥, 자기 자신 없음, 끝까지 고정)
- 돌발 미션 3회 (요원마다 다른 지령, 서버 시간 기준 제한 시간)
- 중간 순위 비공개 → 게임 종료 후 판정 → 예능식 최종 공개와 시상식

---

## 1. 두 가지 모드

| | **MODE A — 오프라인** | **MODE B — 실시간 멀티플레이** |
|---|---|---|
| 파일 | `SECRET9_OFFLINE.html` 한 파일 | `index.html` + `css/` `js/` `data/` (서버에 배포) |
| 서버 | 없음 (LocalStorage) | Supabase (PostgreSQL + RPC + Realtime) |
| 기기 | **한 기기를 돌려 가며** 사용 (요원별 PIN) | 각자 휴대폰으로 QR·작전 코드 참가 |
| 동기화 | 없음 | 관리자↔참가자 실시간 반영, 새로고침·재접속 후 복구 |
| 용도 | 테스트·시연·소규모 | 실제 MT 진행 |

화면 상단 배지로 항상 모드가 표시됩니다: **`OFFLINE · 한 기기`**(금색) / **`LIVE · 실시간`**(초록).
오프라인 모드를 실시간 멀티플레이로 표시하지 않습니다. 오프라인 단일 파일에서는 실시간 모드 버튼이 비활성화되어 있습니다.

### 오프라인으로 바로 해 보기
1. `SECRET9_OFFLINE.html` 을 휴대폰이나 PC 브라우저로 엽니다 (더블클릭 / 파일 공유).
2. **새 작전 개설** → 관리자 비밀번호 설정 → 관리자부터 요원 등록 (닉네임 · 아바타 · 개인 PIN).
3. 기기를 돌리며 각자 **새 요원 등록 → 준비 완료 → 상단 문 아이콘(기기 넘기기)**.
4. **관리자 통제실** → 참가 마감 → 작전 개시. 이후 각자 이름을 누르고 PIN 으로 자기 화면을 봅니다.

---

## 2. 실시간 모드 설치 (Supabase)

### 2-0. 원클릭 배포 (권장)
```bash
gh auth login          # GitHub 로그인 (한 번)
supabase login         # Supabase 로그인 (한 번)
tools/deploy.sh        # Supabase 프로젝트 생성 → SQL 적재 → config.js → GitHub 저장소 + Pages
```
끝나면 `https://<GitHub아이디>.github.io/secret9/` 주소가 출력됩니다. 아래 2-1~2-3 은 같은 작업을 손으로 할 때의 절차입니다.

### 2-1. Supabase 프로젝트 준비
1. <https://supabase.com> 에서 새 프로젝트를 만듭니다 (무료 플랜으로 충분).
2. **SQL Editor** 에서 아래 파일을 **순서대로** 붙여넣고 실행합니다.
   1. `supabase/schema.sql` — 테이블 · 제약조건 · 인덱스 · `s9_signals` Realtime 등록
   2. `supabase/policies.sql` — RLS 활성화, anon 직접 접근 차단, `s9_signals` 만 읽기 허용
   3. `supabase/functions.sql` — 게임 서버 함수 `public.s9_call(jsonb)` 와 내부 함수
   4. `supabase/seed.sql` — 미션 60개 · 직업 9종 · 돌발 미션 · 단어 데이터
3. **Database → Replication(Realtime)** 에서 `s9_signals` 가 `supabase_realtime` 에 포함됐는지 확인합니다 (schema.sql 이 자동 등록, 안 되어 있으면 토글).
4. **Project Settings → API** 에서 `Project URL` 과 `anon public` 키를 복사합니다.

### 2-2. 프론트엔드 설정
`js/config.js` 에 두 값을 넣습니다.
```js
window.S9_CONFIG = {
  SUPABASE_URL: 'https://xxxxxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',   // anon public 키
  PUBLIC_URL: '',                         // QR 에 넣을 주소 (비우면 현재 주소)
  POLL_MS: 15000,
};
```
> ⚠ **service_role 키는 절대 넣지 마세요.** 프론트엔드에는 anon 키만 들어가며, anon 키로는 어떤 게임 테이블도 직접 읽거나 쓸 수 없습니다.

### 2-3. 배포 (빌드 과정 없음 — 정적 파일)
- **Vercel**: 저장소를 Import → Framework `Other` → Build Command 비움 → Output Directory `.` → Deploy
- **Netlify**: Add new site → 폴더를 드래그 앤 드롭 (또는 Git 연결, Publish directory `.`)
- 그 밖에 GitHub Pages, Cloudflare Pages 등 HTTPS 정적 호스팅이면 어디든 됩니다.

배포 주소에서 **새 작전 개설** → 대기실/통제실의 **QR 코드**를 참가자가 찍으면 바로 참가 화면이 열립니다 (`?room=작전코드`).

### 2-4. 로컬에서 실시간 모드 시험 (선택, Docker 필요)
```bash
tools/local-stack.sh start          # Postgres 15 + PostgREST (localhost:3001), SQL 4개 자동 적재
node tools/dev-server.mjs 8080      # 정적 파일 + /rest/v1 프록시 → http://localhost:8080
tools/local-stack.sh stop
```
로컬 스택에는 Supabase Realtime 이 없으므로 클라이언트가 자동으로 5초 폴링으로 동작합니다.

---

## 3. 보안 구조

- **모든 게임 동작은 서버 함수 하나(`s9_call`, SECURITY DEFINER)로만** 처리됩니다. 미션 배정, 보고, 교체, 저격, 능력, 돌발 미션, 판정, 점수 계산 모두 PostgreSQL 함수 안에서 트랜잭션·행 잠금(`FOR UPDATE`)으로 실행됩니다.
- **Row Level Security**: 모든 게임 테이블은 RLS + anon/authenticated 권한 회수. anon 이 읽을 수 있는 것은 `s9_signals(room_code, version, status)` 뿐이며 비밀 정보가 없습니다.
- **화면에서 숨기는 방식이 아닙니다.** 서버가 요청자에게 허용된 데이터만 만들어 보냅니다. 개발자 도구·네트워크 탭을 봐도 다른 요원의 미션·직업·타깃·저격 내용은 존재하지 않습니다.
  - 참가자: 내 미션/직업/타깃/저격/능력 결과만
  - 관리자(진행 전용): 전체 열람
  - 관리자(게임 참여): 진행 중에는 통계만, 다른 사람의 비밀은 서버에서 차단. 판정은 게임 종료 후
  - 점수·순위·저격 결과·능력 효과: 최종 확정(FINISHED) 전에는 누구에게도 내려가지 않음
- **인증**: 참가자 세션 토큰과 6자리 인증 코드, 관리자 비밀번호는 모두 해시로만 저장. 인증 코드 5회 연속 실패 시 10분 잠금. 게임 초기화는 확인 팝업 + 관리자 비밀번호 재인증.
- **서버 검증**: 저격권·교체권·능력 초과 사용, 제한 시간 지난 보고, 종료 후 저격, 자기 자신 저격, 시작 후 참가자 변경 등은 서버에서 거부합니다. 시간은 항상 서버 시각 기준입니다.
- **중복 요청 방지**: 버튼 잠금 + 저격·능력에 `request_id` (같은 요청을 다시 보내도 한 번만 처리), 점수 이벤트에 유일 제약.
- **XSS 방지**: 모든 사용자 입력은 화면 출력 시 이스케이프, 서버에서 길이·형식 검증.

---

## 4. 게임 진행

```
사이트 접속 → 작전 개설/참가 → 닉네임·아바타 → 대기실(준비 완료) → 관리자 참가 마감 → 작전 개시
→ 요원 코드 발급(기밀문서 개봉) → 비밀 타깃 · 기본 미션 3개 · 비밀 직업
→ 실제 MT 활동 중 미션 수행 · 성공 보고 · 저격 · 능력 사용 · 돌발 미션
→ 종료 시각 도달(또는 관리자 종료) → 판정(미션·돌발·저격) → 최종 결과 확정
→ STEP 1 미션 공개 → STEP 2 타깃 관계도 → STEP 3 저격 기록 → STEP 4 직업·능력 → STEP 5 순위 발표 → 특별상
```
상태: `LOBBY`(모집) → `READY`(마감·시작 대기) → `ACTIVE`(진행) → `REVIEW`(종료·판정) → `FINISHED`(결과 공개)

### 점수
| 항목 | 점수 |
|---|---|
| 기본 미션 성공 (쉬움/보통/어려움) | +100 / +200 / +300 |
| 저격 성공 / 실패 | +200 / −100 |
| 저격당한(발각된) 미션 | 0점 |
| 돌발 미션 성공 | +50 |
| 더블 요원 지정 미션 | 해당 미션 점수 ×2 |
| 도둑 | 대상에게서 최대 100점 (대상의 미션 점수 이내) |

계산 순서: 기본 미션 확정 → 돌발 미션 → 저격 성공 판정 → 방패·유령 방어 → 발각 미션 무효 → 암살자 → 더블 요원 → 저격 점수 → 도둑 → 최종 점수·순위.
음수 점수 가능. 동점 시 기본 미션 성공 수 → 저격 성공 수 → 어려움 미션 성공 수 → 공동 순위.
같은 데이터면 언제 계산해도 같은 결과가 나옵니다 (결정적 계산).

### 비밀 직업 (각 1회)
암살자 · 탐정 · 도둑 · 방패(자동) · 예언자 · 더블 요원 · 해커 · 저격수 · 유령 — 설명은 게임 안 **게임 규칙** 화면과 `data/roles.json` 참고.

---

## 5. 미션·직업 데이터 바꾸기 (코드 수정 없이)

- **게임 시작 전 통제실에서**: 미션 추가 · 수정 · 삭제 · 사용 여부 (해당 작전에만 적용)
- **기본 데이터 자체를 바꾸려면** `data/missions.json`, `data/roles.json`, `data/emergency_missions.json`, `data/words.json` 을 수정한 뒤
  - 실시간: `node tools/gen-seed.mjs` → 새 `supabase/seed.sql` 을 SQL Editor 에서 다시 실행
  - 오프라인: `node tools/build-offline.mjs` → 새 `SECRET9_OFFLINE.html`

미션 필드: `difficulty`(1~3), `content`, `needs_target`(타깃 대상), `min_people`(필요한 다른 참가자 수 — 인원보다 많으면 자동 제외), `tags`(food·song·photo·touch — 방 설정에서 불가로 하면 자동 제외), `keyword`(탐정 능력에 표시), `word_type`(지정 단어 미션).

> 음주 강요 · 위험 행동 · 사생활 침해 미션은 넣지 마세요. 신체 접촉 미션(`touch`)은 카드에 “상대 동의 필수” 경고가 표시됩니다.

---

## 6. 프로젝트 구조

```
SECRET9/
├─ index.html                 실시간(+오프라인) 버전 진입점
├─ SECRET9_OFFLINE.html       오프라인 단일 파일 (tools/build-offline.mjs 로 생성)
├─ css/  style.css · animations.css · responsive.css
├─ js/
│  ├─ config.js     Supabase URL·anon 키
│  ├─ app.js        부팅 · 라우팅 · 상태 동기화 · HOME/LOG 화면
│  ├─ auth.js       세션 저장 · 복구
│  ├─ room.js       메인 · 작전 개설 · 참가 · 대기실 · 요원 발급 · 규칙
│  ├─ mission.js    미션 카드 · 개봉 · 성공 보고 · 교체
│  ├─ sniper.js     저격
│  ├─ skill.js      비밀 직업 능력
│  ├─ emergency.js  돌발 미션 경보 · 보고
│  ├─ score.js      최종 공개 · 시상식
│  ├─ admin.js      관리자 통제실 · 판정
│  ├─ realtime.js   백엔드 연결 (LocalBackend / RemoteBackend + Realtime 구독)
│  ├─ engine.js     오프라인 게임 엔진 (서버 함수와 같은 규칙)
│  ├─ sound.js      Web Audio 효과음 합성
│  └─ ui.js         공통 UI · 아바타 · 연출 효과
├─ data/      missions.json · roles.json · emergency_missions.json · words.json
├─ assets/    icons/ (효과음은 Web Audio 로 합성, 아바타는 SVG 로 생성 → 별도 파일 없음)
├─ supabase/  schema.sql · policies.sql · functions.sql · seed.sql
├─ docs/API.md   서버 함수 요청/응답 계약 (오프라인 엔진과 SQL 이 같은 계약을 구현)
└─ tools/     데이터·시드·오프라인 빌드, 테스트, 로컬 스택, 개발 서버
```

---

## 7. 테스트

```bash
node tools/test-engine.mjs                 # 오프라인 엔진 규칙 테스트 (9인 시나리오)
tools/sql-test/run.sh                      # SQL 백엔드 시나리오 테스트 (Docker: PostgreSQL 15)
PW_DIR=<playwright 설치 폴더> node tools/e2e-offline.mjs   # 오프라인 파일 화면 조작 E2E (모바일 뷰포트)
```

결과는 아래 **8. 테스트 결과** 참고.

---

## 8. 테스트 결과

실행일 2026-12-19 · 모두 통과.

**① SQL 백엔드 — `tools/sql-test/run.sh`** (PostgreSQL 15 컨테이너, 모든 호출을 `anon` 권한으로 `s9_call` 경유): **51/51 그룹 PASS**

| ID | 항목 | 결과 |
|---|---|---|
| T01 | 참가자 등록 · 닉네임 중복 차단 | PASS |
| T02 | 타깃 단일 순환 · 자기 자신 없음 | PASS |
| T03/T04 | 미션 배정 · 개인별 쉬움/보통/어려움 1개씩 · 중복 없음 | PASS |
| T05 | 성공 보고 저장 (+사진 열람 권한) | PASS |
| T06 | 미션 교체 (같은 난이도, 이전 미션 재지급 없음) | PASS |
| T07/T08 | 저격권 1개 차감 · 초과 사용 차단 | PASS |
| T09/T10 | 저격 성공 +200·미션 발각 0점 / 실패 −100 | PASS |
| T11/T12 | 방패 첫 유효 저격 방어 / 더블 요원 2배 | PASS |
| T13 | 특수 능력 중복 사용 차단 | PASS |
| T14 | 제한 시간 지난 돌발 보고 차단 | PASS |
| T15 | 인증 코드 복구 · 5회 실패 잠금(실패 횟수 저장) | PASS |
| T17 | 남의 미션·직업 데이터 차단 · 테이블 직접 접근 거부 | PASS |
| T18 | 참가자 토큰으로 관리자 동작 차단 | PASS |
| T19 | 점수 산정 결정성 (반복 계산 동일) | PASS |
| T21 | 중복 요청 (동시 요청 포함) 한 번만 처리 | PASS |
| T24 | 관리자 참여 모드: 진행 중 비밀 정보 null | PASS |
| T26 | 인원보다 많은 사람이 필요한 미션 제외 | PASS |
| X01–X29 | 암살·유령·도둑·예언자, 공동 순위, 특별상, 점수 이벤트 합계·유일키, 초기화, 자동 돌발/종료, 30·10분 경고, 시간 연장, 내보내기에 해시·사진 없음 등 | 전부 PASS |

동시성: 남은 저격권 1개에서 다른 세션 두 곳이 동시에 저격 → 정확히 1건만 성공.

**② 오프라인 엔진 — `node tools/test-engine.mjs`**: **55/55 PASS** (위 T 항목을 같은 규칙으로 엔진에서 재검증 + 4인 방 미션 제외, 초기화 재인증 등)

**③ 오프라인 단일 파일 E2E — `tools/e2e-offline.mjs`** (iPhone 13 뷰포트, 실제 화면 조작): 작전 개설 → 5명 등록 → 마감·개시 → 기밀문서 개봉 → 보고·교체 → 저격(확인 팝업·조준경) → 능력 → 돌발 경보 → 요원 교대 → 종료·판정·확정 → 6단계 시상식 → 새로고침 복구.
콘솔 오류 0 · 가로 스크롤 없음 · 기기 교대 시 다른 요원의 미션 노출 없음 · 요원이 기기를 쥔 동안 통제실 잠김.

**④ 실시간 멀티 기기 E2E — `tools/e2e-live.mjs`** (로컬 PostgreSQL + PostgREST, 관리자 1 + 요원 4 를 별도 브라우저로): **20/20 PASS**, 오류 0

| 항목 | 결과 |
|---|---|
| LIVE 배지 · QR 생성 · QR 링크로 작전 코드 자동 입력 | PASS |
| 중복 닉네임 차단 · 대기실 동기화 | PASS |
| 진행 전용 관리자 전체 열람 · 타깃 순환 | PASS |
| **네트워크 응답 수준 비밀 분리** (요원 4명 모두: 남의 미션 id·직업·타깃 0건) | PASS |
| 새로고침 복구 · 인증 코드로 다른 기기 복구 · 이전 기기 세션 무효화 | PASS |
| 돌발 미션 경보가 다른 기기에 전파 | PASS |
| 종료 후 저격 서버 차단 · 저격 판정 반영 · 전원 결과 화면 전환 · 결과 동일 | PASS |

**⑤ 실제 배포본 E2E — `S9_BASE=https://kimsuckhyun.github.io/secret9/ node tools/e2e-live.mjs`** (GitHub Pages + Supabase 서울 리전): **21/21 PASS** — 위 ④ 항목 전부 + Supabase Realtime 웹소켓 구독(`joined`) 확인. 시험 후 테스트 방은 삭제.

Supabase 보안 점검(Advisors): 남은 항목은 의도된 설계뿐 — 모든 테이블 RLS 켜짐·정책 없음(직접 접근 전면 차단), `s9_call` 만 anon 실행 허용(함수 안에서 토큰 검사).

---

## 9. 알려진 제한 · 메모

- Web Push 알림은 쓰지 않습니다. 돌발 미션은 앱 화면이 켜져 있을 때 실시간으로 울리며, 꺼져 있었다면 다시 열 때 남은 시간과 함께 경보가 뜹니다.
- 사진은 선택 사항이며 휴대폰에서 압축(JPEG)한 뒤 보고서와 함께 저장됩니다. 오프라인 모드는 기기 저장 공간 때문에 더 작게 압축되며, 저장에 실패하면 텍스트만 제출할 수 있습니다.
- 오프라인 모드는 한 기기 안에서만 동작합니다 (같은 브라우저의 여러 탭은 서로 갱신됨).
- iOS Safari 는 첫 터치 이후에만 소리가 납니다. 진동은 iOS 에서 지원되지 않습니다.
- 효과음 · 애니메이션 · CRT 효과 · 진동은 설정(톱니바퀴)에서 각각 끌 수 있습니다.

---

## 10. 지침서 해석 메모

전달받은 지침서는 8장(저격) 이후가 깨진 상태로 들어와, 아래 항목은 읽을 수 있는 부분을 바탕으로 해석해 구현했습니다. 원문과 다르면 `data/*.json`(미션·직업·돌발 미션)과 `js/engine.js` · `supabase/functions.sql`(점수 규칙, 두 파일은 같은 규칙)을 함께 고치면 됩니다.

- 저격: 성공 +200 / 실패 −100, 발각된 미션 0점, 같은 미션은 최초 유효 저격자만 인정, 판정은 게임 종료 후 관리자
- 비밀 직업 9종: 암살자(대상 미션 1개 무작위 무효) · 탐정(키워드 1개) · 도둑(최대 100점) · 방패(첫 유효 저격 자동 방어) · 예언자(다음 돌발 지령 미리 보기) · 더블 요원(보고 전 미션 2배) · 해커(교체권 +1) · 저격수(저격권 +1) · 유령(지정 미션 첫 유효 저격 무효)
- 돌발 미션: 12종, 성공 +50, 제한 5~10분, 요원마다 다른 지령, 게임 시간 15~85% 구간 자동 발동(또는 관리자 수동)
- 특별상 8종: 전설의 요원 · 명사수상 · 헛다리상 · 투명인간상 · 공공의 적 · 긴급 출동상 · 미션 집착상 · 반전의 주인공 (해당자 없으면 생략)
- 미션 보고 판정: 진행 전용 관리자는 진행 중에도, 참여 관리자는 종료 후 판정
