# Putthink 구독·무료 횟수·초대 — 서버 설계안 (최적안 확정)

동일 Supabase 프로젝트 `akyqqqcytdrheqvjvkps`.  
**보존:** `data_room_requests`, `contact_messages`, `press_kit_downloads`, `field_tests`, `traction_metrics` + 관련 Auth(매직링크).  
**폐기:** `putt_showcase`, `showcase_likes`, `hall_of_fame`, storage `putt-showcase`, `hof-monthly`.  
**교체:** 앱 경제 스키마(`profiles`, 초대, 횟수) + Edge Functions.  
SoT: 이 폴더 (`PutthinkSite/supabase/`).

---

## 1. 설정값 (`app_config` 키)

| key | default | 의미 |
|---|---|---|
| `base_free_runs` | 9 | 계정당 기본 평생 횟수 |
| `invitee_bonus_runs` | 0 | 피초대자 추가 지급 |
| `inviter_bonus_runs` | 9 | 첫 스캔 완료 시 초대자 +N |
| `grant_size` | 3 | 오프라인 허가분 상한 |
| `grant_ttl_days` | 7 | 허가 TTL |
| `invite_cap` | null | 초대 인원 상한(null=무제한) |
| `invite_code_attempts_max` | 8 | 짧은 창 내 실패 허용 |
| `invite_code_lock_minutes` | 30 | 실패 초과 시 잠금 |

---

## 2. 테이블 (개념)

### `profiles` (재정의)
- `id` uuid PK → `auth.users`
- `apple_user_id` text null — Sign in with Apple `sub` (팀 이전 대비 컬럼; 추후 transfer 매핑 가능)
- `base_remaining` int
- `bonus_remaining` int
- `referred_by` uuid null → profiles
- `invite_code_locked` bool — 코드 1회 등록 후 true
- `first_guidance_at` timestamptz null
- `created_at` / `updated_at`

표시 잔량 = `base_remaining + bonus_remaining` (+ 기기 유효 허가 잔여는 클라이언트/응답 필드).

### `invite_codes`
- `code` text PK (8자, 0O1I 제외, 대소문자 무시 저장은 upper)
- `user_id` uuid unique
- `created_at`

### `invite_edges`
- `invitee_id` PK, `inviter_id`, `registered_at`
- 1단계 관계만. 보상 여부는 `invite_rewards`.

### `invite_rewards`
- `inviter_id`, `invitee_id` unique
- `amount`, `granted_at`
- 플래그용 `anomaly_flag` bool default false

### `grants` (오프라인 허가)
- `id` uuid
- `user_id`, `device_id` text
- `granted` int, `settled` int default 0
- `expires_at`, `returned_at` null, `created_at`
- 활성: `returned_at is null` and `settled < granted`
- 기기당 활성 허가 1개

### `guidance_events` (멱등)
- `session_id` text PK (클라이언트 스캔 세션)
- `user_id`
- `consumed` bool — 비구독 차감 여부
- `counted_as_first` bool
- `created_at`

### `account_tombstones` (삭제 후 재가입)
- `apple_hash` text PK — `sha256(pepper || apple_user_id)`
- `base_remaining_at_delete` int
- `consumed_base_lifetime` int — 참고용
- `deleted_at`

### `idempotency_keys`
- `key` text PK, `user_id`, `response_json`, `created_at`

### `invite_attempt_limits`
- `bucket` text PK (user_id 또는 device_id), `failures`, `locked_until`

---

## 3. Edge Functions

공통: Bearer 유저 JWT + anon apikey. service role은 함수 내부만.  
모든 쓰기: 요청 시 해당 `user_id` 행 잠금 → **미정산/지각 정산 반영 → TTL 미사용 반환 → 본 작업**.  
멱등 키 헤더 또는 body `idempotency_key`.

| 함수 | 역할 |
|---|---|
| `ensure-account` | Apple 로그인 후 프로필 생성/재가입 복원(tombstone → base만) |
| `register-invite` | 초대 코드 등록(본인/기존/없음/잠금/상한) |
| `acquire-grant` | 허가분 발급 `min(grant_size, base+bonus)`, 선차감은 grants로 예약(잔량에서 차감) |
| `report-guidance-ready` | 세션 멱등: (비구독) 허가/잔량 차감 + 첫 완료 시 초대자 +bonus |
| `invite-status` | 내 코드, 초대한 수, 받은 보너스 합, 미확인 보상 알림 |
| `delete-account` | tombstone 기록, 관계 정리, Apple 토큰 철회(비밀키), auth user 삭제 |

구 함수 제거/대체: `claim-free-tier`, `consume-free-run`, `ensure-invite-code`, `hof-monthly`.

### `report-guidance-ready` 입력
```
session_id, device_id, is_subscribed, grant_id?, idempotency_key
```
- 구독: 차감 스킵, 첫 완료만 마킹·보상.
- 비구독: 활성 grant에서 1 소비(`settled++`). grant 없거나 소진 시 온라인 잔량에서 bonus→base 차감. 불가 시 오류.
- 지각 정산(만료·반환된 grant_id): 현재 합산 잔량에서 차감, floor 0.

### 로그인·초대 게이트 (앱)
- `referred_by` 있고 `first_guidance_at` null → 스캔 전 로그인 필수(구독자 포함).

---

## 4. 오류 코드

| code | HTTP | 의미 |
|---|---|---|
| `unauthorized` | 401 | |
| `not_configured` | 500 | |
| `account_required` | 401 | |
| `no_balance` | 402 | 잔량/허가 없음 |
| `grant_exceeded` | 409 | 정산이 허가량 초과 |
| `invite_self` | 400 | |
| `invite_not_found` | 404 | |
| `invite_existing_user` | 403 | 과거 계정/소비 |
| `invite_already_set` | 409 | |
| `invite_locked` | 429 | 시도 제한 |
| `invite_cap` | 403 | 상한 |
| `idempotent_replay` | 200 | 동일 응답 |
| `rate_limited` | 429 | |
| `invalid_request` | 400 | |

---

## 5. 정리 스크립트 (1회)

1. 백업 덤프.
2. showcase/HOF/스토리지 드롭.
3. `device-%@example.com` auth 유저 + profiles 삭제 (data-room 이메일 제외).
4. 앱 경제 테이블 재적용 마이그레이션.
5. Edge deploy.

---

## 6. 수용 누수

지각 정산 + floor 0 조합으로 **허가분 크기(기본 3) 수준의 이론상 초과 사용** 가능. 무한 무료는 TTL+지각차감으로 차단.
