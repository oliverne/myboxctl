# Phase 24 — Agent Error Contract & Ergonomics

상태는 `docs/PROGRESS.md`가 소유한다. 이 문서는 AI 에이전트가 영어 에러 문자열을 파싱하지 않고
안정적인 `error.code`로 분기하며, 서브프로세스 환경에서 JSON 모드를 일관되게 쓰도록 하는 계획과
완료 기준을 정의한다.

## 상태와 진입 조건

- 상태: `pending`
- 활성 phase: 없음
- Phase 20 완료 후 시작한다.
- 구현을 시작할 때 `docs/PROGRESS.md`에서 Phase 24만 `in_progress`로 변경한다.

## 목표

1. `upload`, `download`, `mkdir`, `delete`, 설정 로드 오류(전 명령)의 주요 도메인 오류에 안정적인
   `error.code`를 부여해 `code: null` 모호성을 제거한다.
2. `MYBOX_JSON=1` 환경 변수로 서브프로세스 세션 전체에서 기본 `--json` 출력을 활성화할 수 있게
   한다.
3. `CommandName` 타입, argv 부트스트랩 파서, `cli-contract.md`의 작은 불일치를 정리한다.

## Public CLI 계약

- `schemaVersion: 1` envelope 구조와 기존 exit code(0, 2–8, 70)는 유지한다.
- `error.code` 네임스페이스: MYBOX API 오류 시 서버 응답 코드를 전달하고, 로컬/도메인 오류 시
  `myboxctl`의 `UPPER_SNAKE_CASE` 코드를 반환한다.
  - **기존 유지**: `REMOTE_NEWER`, `REMOTE_TYPE_CONFLICT`, `FILE_TOO_LARGE`, `REMOTE_CHANGED`,
    `UNICODE_NAME_COLLISION`, `PORTABLE_NAME_COLLISION`, `NAME_NOT_SINGLE_COMPONENT`,
    `NAME_INVALID`, `NON_PORTABLE_NAME`, `NAME_CONFLICT`, `MUTATION_UNCONFIRMED`,
    `FOLDER_CREATION_UNCERTAIN`, `DOWNLOAD_CONTENT_FAILED`, `RATE_LIMIT_STATE_UNAVAILABLE`,
    `CHECKPOINT_*`, `RESUME_*`, `API_RESPONSE_INVALID`
  - **신규 부여**: `PAT_MISSING`, `CONFIG_INVALID`, `LOCAL_FILE_EXISTS`, `RECURSIVE_REQUIRED`,
    `DESTINATION_DIR_MISSING`, `DESTINATION_NOT_DIRECTORY`, `TARGET_IS_DIRECTORY`, `TARGET_IS_FILE`,
    `ROOT_OPERATION_FORBIDDEN`
- `MYBOX_JSON`:
  - 우선순위: CLI `--json` 최우선(`MYBOX_JSON=0`이어도 JSON), 다음으로 `MYBOX_JSON` (`1`/`true` →
    JSON, `0`/`false`/미설정 → human).
  - `--help`, `-h`, `--version`, `-V`는 기존처럼 commander 텍스트 출력을 유지한다.
  - 그 외 잘못된 `MYBOX_JSON` 값은 `invalid-arguments`(exit 2, `CONFIG_INVALID`)로 실패하며,
    argv에 `--json`이 있으면 JSON envelope, 없으면 human stderr로 출력한다.
- `src/output.ts`의 `CommandName` union에 `"rename" | "move"`를 포함한다(자동완성·계약 정합성).

## 설계와 정책

- `ConfigError`에 `code` 필드를 추가하고 `src/errors.ts`의 `normalizeError()`가 `Error` 인스턴스의
  `code`를 보존하도록 수정해 설정 로드 오류(`PAT_MISSING`, `CONFIG_INVALID`)가 `code: null`로
  사라지지 않게 한다.
- JSON 모드 판정을 단일 함수 `resolveJsonMode(argv, env)`로 통합해 `mergedOptions`, `wantsJson`,
  `parseDiagnosticBootstrap().options.json`, `createEventPresentation({ json })`, `runCli`의
  bootstrap/최종 실패 경로가 모두 동일한 규칙을 따르게 한다.
- `src/cli.ts`의 `commandFromArgv`와 `src/diagnostics.ts`의 `parseDiagnosticBootstrap` 양쪽에서
  `--diagnostic-log`, `--checkpoint`, `--resume`, `--tz` 등 모든 value-taking 옵션을 일관되게
  건너뛰도록 정리한다.

## 비범위

- `schemaVersion: 2` 전환 또는 envelope top-level 키 변경
- 기존 exit code 매핑 변경
- MYBOX 서버 응답 에러 코드 재매핑

## 구현 순서

### P24-A — `error.code` 카탈로그 및 `ConfigError`/`normalizeError` 수정

- `ConfigError`에 `code`를 추가하고 `normalizeError`가 `code`를 보존하도록 수정한다.
- `upload`, `download`, `mkdir`, `delete`, `config`, `remote/path`에 신규 도메인 `error.code`를
  일관되게 지정한다.

### P24-B — `MYBOX_JSON` 단일 판정 및 CLI 파서/타입 정리

- `resolveJsonMode(argv, env)`를 도입해 `cli.ts`, `diagnostics.ts`, `human-ui.ts`의 JSON 판정을
  단일화한다.
- `CommandName`에 `"rename" | "move"`를 포함하고 `commandFromArgv`와 `parseDiagnosticBootstrap`의
  value-taking 옵션 처리를 통합한다.

### P24-C — 회귀 테스트와 계약·스킬 동기화

- 신규 `error.code`(설정 오류 포함)와 `MYBOX_JSON`(성공/실패/bootstrap 오류/진단 로그/`--help`
  예외/잘못된 값)에 대한 unit 및 CLI subprocess 테스트를 추가한다.
- `docs/reference/cli-contract.md`(도메인 `error.code` 표, `MYBOX_JSON`, `action` 요약의 `rename`/
  `move`), `.env.example`, `.agents/skills/myboxctl/`을 갱신한다.

## 검증

```bash
bun run format
bun run check
git diff --check
```

## 완료 조건

- 신규 및 기존 도메인 오류가 모두 문서화된 `error.code`를 반환한다(`ConfigError` 포함).
- `MYBOX_JSON=1` 서브프로세스에서 성공/실패/진단 로그의 JSON 모드가 일관되게 동작한다.
- `docs/reference/cli-contract.md`와 `.agents/skills/myboxctl/`이 최신 계약과 일치한다.
