# Phase 26 — Read-only Preflight (`status` & `--dry-run`)

상태는 `docs/PROGRESS.md`가 소유한다. 이 문서는 실제 원격/로컬 mutation을 실행하기 전에
인증·요금제·용량 상태와 변경 계획을 읽기 전용으로 사전 검증하는 계획과 완료 기준을 정의한다.

## 상태와 진입 조건

- 상태: `pending`
- 활성 phase: 없음
- Phase 20 완료 후 시작한다.
- 구현을 시작할 때 `docs/PROGRESS.md`에서 Phase 26만 `in_progress`로 변경한다.

## 목표

1. `myboxctl status [--json]`으로 PAT 유효성, 적용 요금제·rate-limit preset, 스토리지 사용량과
   `maxFileBytes`를 한 번에 확인한다.
2. 변경 명령(`upload`, `download`, `delete`, `rename`, `move`)의 `--dry-run`으로 실제 쓰기/삭제·일일
   한도 소모 없이 예상 결과와 충돌 여부를 미리 검증한다.

## Public CLI 계약

### `status [--json]`

- `CommandName`에 `"status"`, `CommandAction`에 `"checked"`를 추가한다.
- `GET /v1/drive/storage`(`storageResponseSchema`)를 호출해 인증과 스토리지 정보를 조회한다.
- JSON `data` 필드 매핑:
  - `authenticated`: `true`
  - `plan`: 설정된 요금제 또는 `null`, `isDefaultPlan`: boolean
  - `rateLimits`: `searchRequestsPerMinute`, `deleteRequestsPerMinute`, `otherRequestsPerMinute`,
    `downloadUrlsPerDay`
  - `storage`: `quotaBytes`(API), `usedBytes`(API), `availableBytes`(`Math.max(0, quotaBytes - usedBytes)`),
    `maxFileBytes`(API)
  - `diagnosticsOnError`: boolean
- PAT 미설정(exit 2) 및 인증 실패(401/403, exit 3)는 `authenticated: false` 성공이 아니라 기존
  계약대로 failure로 반환한다.
- PAT, `Authorization` header, credentials 내용 등 민감 정보는 절대 출력하지 않는다.

### `--dry-run`

- 지원 명령: `upload`, `download`, `delete`, `rename`, `move`.
- JSON envelope: `CommandAction`에 `"planned"`를 추가해 top-level `action`은 `"planned"`로
  고정하고, `data`에 `dryRun: true` 및 `plannedAction`(`"uploaded"`, `"overwritten"`, `"skipped"`,
  `"downloaded"`, `"deleted"`, `"already-absent"`, `"renamed"`, `"moved"`, `"unchanged"` 등)을
  포함한다.
- 무변경 경계(모든 명령 공통):
  - 원격 `POST`/`PUT`/`DELETE` **0회**
  - `upload --dry-run`: `runEnsureDir`(원격 폴더 생성) **0회**, `createUpload` **0회** (`--mkdir`
    충족 가능성만 판정)
  - `download --dry-run`: `createDownloadUrl`(`GET /v1/drive/files/*/download`) **0회** (1회용 URL
    발급 및 일일 다운로드 한도 비소모)
  - 로컬 파일 쓰기·atomic commit·checkpoint/lock 파일 생성 **0회**
- 조합 규칙: `--dry-run`과 `--checkpoint` 또는 `--resume`의 조합은 exit 2(`invalid-arguments`)로
  거부한다.
- 단일 대상은 실제 실행과 동일한 preflight 충돌(`REMOTE_NEWER`, `LOCAL_FILE_EXISTS`, `NAME_CONFLICT`,
  `not-found` 등)을 검사하고, `--recursive`는 전체 manifest(파일 수, 폴더 수, 총 바이트, 제외된
  `._` 수)와 destination 검증 결과를 반환한다.

## 설계와 정책

- `status`는 기존 `MyboxClient.getStorage()`와 `loadConfig()`를 재사용하며 새 API endpoint를 추가하지
  않는다.
- `--dry-run`은 mutation 및 download URL 발급 직전 경계에서 중단하며, rate limiter는 읽기/조회
  호출에만 기존대로 적용한다.

## 비범위

- 새 MYBOX Open API endpoint 추가
- 원격 파일 content hash 비교
- interactive 확인 프롬프트(`-i`)

## 구현 순서

### P26-A — `status` 명령

- `src/features/status.ts`와 `cli.ts`/`output.ts` 연결을 구현하고 `quotaBytes`/`availableBytes`
  매핑, 인증 실패 exit 3, redaction, fake HTTP/CLI subprocess 테스트를 추가한다.

### P26-B — `--dry-run` 구현

- `upload`(단일·재귀), `download`(단일·재귀), `delete`, `rename`, `move`에 `--dry-run` 경로와
  `--checkpoint`/`--resume` 조합 거부를 추가한다.
- fake HTTP 서버에서 `POST`/`PUT`/`DELETE` 및 `GET /v1/drive/files/*/download`·`runEnsureDir` 호출
  0회, 로컬 디스크·checkpoint 미생성 검증 테스트를 작성한다.

### P26-C — 문서와 계약 동기화

- `docs/reference/cli-contract.md`, `.agents/skills/myboxctl/`, `README.md`, `README.ko.md`를 갱신한다.

## 검증

```bash
bun run format
bun run check
git diff --check
```

## 완료 조건

- `status`가 PAT 노출 없이 인증·플랜·`quotaBytes`/`usedBytes`/`availableBytes`/`maxFileBytes`를
  정확히 보고한다.
- 모든 `--dry-run` 실행이 원격 mutation, `createDownloadUrl`, `runEnsureDir`과 로컬 디스크 쓰기를
  전혀 발생시키지 않는다.
- 충돌/오류 조건과 `--checkpoint`/`--resume` 조합 거부가 계약대로 동작한다.
