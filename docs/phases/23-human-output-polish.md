# Phase 23 — Human Output Polish

상태는 `docs/PROGRESS.md`가 소유한다. 이 문서는 `--json`의 `schemaVersion: 1` 계약을 깨지 않고
터미널 human 출력의 가독성과 일관성을 높이는 실행 계획과 완료 기준을 정의한다.

## 상태와 진입 조건

- 상태: `pending`
- 활성 phase: 없음
- Phase 20 완료 후 시작한다. (보류 중인 Phase 21–22와 독립적으로 진행 가능)
- 구현을 시작할 때 `docs/PROGRESS.md`에서 Phase 23만 `in_progress`로 변경한다.

## 목표

사람이 터미널에서 `myboxctl`을 직접 실행할 때 시간대(KST 등), 테이블 정렬, 용량/진행률, 재개
안내를 직관적으로 읽을 수 있게 한다.

```text
TYPE          SIZE  MODIFIED              NAME
folder           -  2026-10-15 23:30 KST  reports/
file      12.4 KiB  2026-10-15 23:31 KST  summary.md
```

## Public CLI 계약

- `--json`의 `modifiedAt`(UTC ISO 8601), `sizeBytes`, `name`, exit code 계약은 변경하지 않는다.
- human 출력(`list`, `info`)의 수정 시각은 기본 시스템 로컬 시간대(`YYYY-MM-DD HH:mm <TZ>`,
  `hourCycle: "h23"`)로 표시한다.
- 시간대 라벨 규칙:
  - IANA 시간대가 `Asia/Seoul`이면 `KST`로 표시한다.
  - `UTC` 또는 `Etc/UTC`이면 `UTC`로 표시한다.
  - 그 외 시간대는 `Intl.DateTimeFormat(..., { timeZoneName: "short" })`가 반환하는 라벨(예:
    `GMT+9`, `PST`)을 그대로 사용한다.
- `--tz <IANA|UTC>` 옵션은 `list`와 `info` 서브커맨드에만 노출한다(mutating 명령이 출력 렌더링
  오류로 원격 변경 후 exit 2 실패하는 경로를 원천 차단).
- 시간대 우선순위는 `--tz <IANA|UTC>` → `MYBOX_TIMEZONE` → `config.json`의 `timezone` → 시스템
  로컬 시간대다. 유효하지 않은 시간대는 어떤 원격 호출도 시작하기 전에 exit 2(`invalid-arguments`)로
  거부한다.
- `list` 테이블은 `SIZE` 열을 폭 10으로 우측 정렬(`padStart(10)`, `1023.9 MiB` 수용)하고 folder
  이름 끝에 `/`를 표시한다.
- ANSI 스타일(folder, 경고, 오류)은 stderr/stdout이 TTY이고 `NO_COLOR`가 비어 있거나 미설정일
  때만 최소 적용한다. non-TTY와 `--json`에는 ANSI escape를 출력하지 않는다.
- 공용 `formatBytes`는 공백 있는 형식(`0 B`, `1.2 KiB`, `1.2 MiB`, `1.2 GiB`)으로 통일한다.
  (`human-ui.ts`의 기존 무공백 `1.0MiB` 표기와 테스트·계약 예시를 함께 갱신한다.)
- `download` 진행 표시도 `upload`와 동일한 `[####----]` 프로그레스 바·속도·ETA 포맷을 사용한다.
- `--checkpoint`/`--resume` human 피드백 규칙:
  - `CHECKPOINT_EXISTS`, `CHECKPOINT_LOCKED`, `CHECKPOINT_COMPLETED`, `CHECKPOINT_INVALID`처럼
    재개 대상이 아니거나 잠긴 오류에서는 `--resume` 안내를 출력하지 않는다.
  - 복구 가능한 부분 실패(네트워크·rate-limit·로컬 파일 오류 등)에만 stderr에 `Checkpoint: <path>`와
    `--resume <path>` 재개 안내를 출력한다.
  - `RESUME_UNCERTAIN`에서는 자동 재개 대신 원격 상태 수동 확인 안내를 출력한다.
  - `--resume` 성공 요약에는 건너뛴 파일/폴더 수(`filesSkipped`/`foldersSkipped`)를 표시한다.

## 설계와 정책

- 날짜/시간대 포맷은 표준 `Intl.DateTimeFormat`(`hourCycle: "h23"`)으로 구현하며 외부 날짜/색상
  라이브러리를 추가하지 않는다.
- `MYBOX_TIMEZONE`과 `config.json`의 `timezone`은 `loadConfig()` 시점에 검증하고, `--tz`는
  `list`/`info` 실행 전 옵션 병합 단계(`mergedOptions`)에서 즉시 검증한다.
- `src/cli.ts`의 `commandFromArgv`와 `src/diagnostics.ts`의 `parseDiagnosticBootstrap` 양쪽이
  `--tz` 값을 소비하도록 갱신한다(예: `myboxctl list --tz Asia/Seoul`).
- `config.json`의 `timezone`은 optional string으로 허용하고 unknown field 거부 정책을 유지한다.

## 비범위

- `--json` 필드 breaking change
- TUI 프레임워크 또는 interactive pager 도입
- 다국어(i18n) 메시지 번역

## 구현 순서

### P23-A — 시간대 설정과 공용 포맷터

- `config.ts`에 `timezone` 검증(`Intl.DateTimeFormat` 기반)과 `MYBOX_TIMEZONE` 지원을 추가한다.
- `formatBytes`(`B`~`GiB`, 공백 포함)와 `formatModifiedAt`(`hourCycle: "h23"`, `Asia/Seoul`→`KST`
  정규화)을 공용 helper로 통합한다.

### P23-B — `list`/`info` 테이블, ANSI 및 `--tz`

- `list`/`info`에 `--tz <IANA|UTC>`를 추가하고 실행 전 검증한다.
- `commandFromArgv`와 `parseDiagnosticBootstrap`이 `--tz` 값을 건너뛰도록 갱신한다.
- `list` 테이블 `SIZE` 우측 정렬(폭 10), folder `/` 접미사, TTY/`NO_COLOR` 조건부 ANSI 스타일을
  적용한다.

### P23-C — 진행률 통일 및 checkpoint human 피드백

- `human-ui.ts`의 `download` 진행 출력을 `upload` 프로그레스 바·속도·ETA 포맷과 통일한다.
- checkpoint 실패 코드별 분기 안내와 `--resume` 성공 요약(`filesSkipped`/`foldersSkipped`)을
  추가한다.

### P23-D — 테스트와 문서

- 시간대(`Asia/Seoul`→`KST`, `UTC`, 기타 IANA, invalid), `NO_COLOR`/non-TTY, `formatBytes` 공백
  통일, checkpoint 분기별 human 출력의 unit 및 CLI subprocess 테스트를 추가·갱신한다.
- `docs/reference/cli-contract.md`, `.agents/skills/myboxctl/SKILL.md`,
  `.agents/skills/myboxctl/references/cli-contract.md`, `.env.example`(`MYBOX_TIMEZONE`), `README.md`,
  `README.ko.md`를 갱신한다.

## 검증

```bash
bun run format
bun run check
git diff --check
```

## 완료 조건

- `--json` 출력과 기존 JSON 계약 테스트가 변경 없이 통과한다.
- human `list`/`info`가 로컬 시간대(`Asia/Seoul`에서 `KST`)와 `--tz`/`MYBOX_TIMEZONE`/`config.json`을
  원격 호출 전 검증과 함께 정확히 반영한다.
- non-TTY와 `NO_COLOR=1`에서 ANSI escape가 출력되지 않는다.
- `upload`/`download`의 용량 단위(`GiB` 포함, 공백 통일)와 프로그레스 바가 일관된다.
- checkpoint 비재개 오류에서 잘못된 `--resume` 안내가 출력되지 않는다.
