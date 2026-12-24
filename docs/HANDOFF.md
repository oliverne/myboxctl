# Current handoff

## 인수 목적

**Phase 21**(`stdin Upload`) 로컬 구현, 단위/HTTP/CLI/Node launcher 테스트, 로컬 macOS
`local-transfer-contract` 대체 검증, 실제 MYBOX stdin 단독 live acceptance 및 `v0.6.0` 릴리스
노트 준비를 완료했다. push 후 Ubuntu/Windows CI 확인이 남았으며, 전체 phase 상태와 상세 검증 수치는
[`PROGRESS.md`](PROGRESS.md)가 소유한다.

## 현재 상태

- 작업 경로: `/Users/oliverne/Projects/myboxctl`
- 작업 브랜치: `main` (`98a9091` 기준 `v0.5.0` 배포 완료)
- Phase 00–20, 23–26: `complete`
- Phase 21: `in_progress` (로컬 검증·macOS 대체 검증·live stdin acceptance·`v0.6.0` 노트 준비 완료, Ubuntu/Windows CI 대기)
- Phase 22: `pending` (보류)
- 현재 npm `latest`: `@oliverne/myboxctl@0.5.0` (tag `v0.5.0` → `98a9091`; `publish-npm.yml` run
  `51066704786`, `slsa.dev/provenance/v1`·GitHub Release `v0.5.0`·설치 smoke 확인 완료; CI run
  `51060732971` Ubuntu 24.04/Windows 통과, `macos-latest`는 러너 용량 대기 타임아웃으로 스킵)
- 최신 로컬 검증(Phase 21 구현 기준): `bun run format`, `bun run check` 429 pass / 59 skip(opt-in
  live/probe) / 0 fail, 로컬 macOS `local-transfer-contract` 129 pass / 0 fail, `verify:release-notes -- --tag v0.6.0` 통과,
  `git diff --check` 통과; live stdin acceptance(`upload.test.ts` `-t "uploads a small stdin stream"`) 1 pass(64.85s)

## 구현된 현재 계약

canonical command는 `status`, `list`(`ls`), `info`, `mkdir`, `upload`, `download`, `delete`, `rename`, `move`다.
`--json`은 `schemaVersion: 1` envelope를 stdout에 내고, event는 stderr 정책을 따른다. 상세 계약은
[`reference/cli-contract.md`](reference/cli-contract.md)를 기준으로 한다.

- `rename` / `move`: `resourceId`를 유지하며 mutation 전 충돌·유효성 검사 후 POST 1회 및 ID
  기반 reconcile([`reference/mybox-api.md`](reference/mybox-api.md) API-15).
- Recursive transfer (`--recursive`): manifest 사전 검증, AppleDouble `._` 제외, 기존 tree 비병합,
  bounded-memory download, `error.partialTransfer` 보고.
- Recursive upload checkpoint (`--checkpoint` / `--resume`): exclusive JSON(0600) + `.lock`, 완료
  entry 재검증 skip, `inFlight` 불확실 시 `RESUME_UNCERTAIN`, 실패 시 `resumeCheckpointPath` 노출,
  성공 시 자동 삭제.
- Automatic failure diagnostics (`diagnostics.onError: true`): 실패 시에만 `$XDG_STATE_HOME/myboxctl/diagnostics/`
  (또는 `~/.local/state/myboxctl/diagnostics/`)에 sanitized JSONL(최근 20개) 저장, `diagnosticLogPath`
  노출(`--diagnostic-log` 우선).
- Human output polish (Phase 23): `list`/`info` 로컬 시간대(`Asia/Seoul`→`KST`, `--tz`/`MYBOX_TIMEZONE`/`config.json` `timezone` 지원, `--json`은 UTC 유지), `list` 테이블 `SIZE` 우측 정렬·폴더 `/`·TTY `NO_COLOR` ANSI, `formatBytes`(공백·`GiB`)·`download` 프로그레스 바 통일, checkpoint 비재개/불확실 오류 분기 안내.
- Agent error contract & ergonomics (Phase 24): `PAT_MISSING`/`CONFIG_INVALID`/`LOCAL_FILE_EXISTS`/`RECURSIVE_REQUIRED`/`DESTINATION_DIR_MISSING`/`DESTINATION_NOT_DIRECTORY`/`TARGET_IS_DIRECTORY`/`TARGET_IS_FILE`/`ROOT_OPERATION_FORBIDDEN` 도메인 `error.code` 일관화(`ConfigError`·`normalizeError` 보존 포함), `MYBOX_JSON=1` 단일 `resolveJsonMode`, `CommandName`/`commandFromArgv`/`parseDiagnosticBootstrap`/`cli-contract.md`·스킬 문서 정리.
- List filtering, sorting & context bounds (Phase 25): `list --type <file|folder> --sort <name|modified|size> --reverse --limit <n>`(folder 우선·`null` 끝 배치·`name`→`resourceId` tie-breaker 유지), JSON `data.totalCount`/`data.truncated` 상시 additive 필드 및 human `N of M items` 요약 제공.
- Read-only preflight (Phase 26): `status [--json]`(`authenticated`, `plan`, `rateLimits`, `storage`, `diagnosticsOnError`; `downloadUrlsPerDay` 비마스킹 수정 포함) 및 `upload`/`download`/`delete`/`rename`/`move` `--dry-run`(`action: "planned"`, `data.dryRun: true`, `data.plannedAction`, 원격 mutation/`runEnsureDir`/`createDownloadUrl`/로컬 파일·checkpoint 생성 0회, `--checkpoint`/`--resume` 조합 exit 2 거부).
- stdin 업로드 (`upload - <remote-file>`): `STDIN_IS_TTY`/`STDIN_INTERRUPTED` 차단, preflight 우선 검증(실제 `--mkdir` 폴더 생성과 기존 파일 상세 비교는 spool EOF 후), `0600` exclusive temp spool(`wx+`) 및 정리 실패 시 `upload.spool-cleanup-failed` 경고 발행, `--dry-run` 시 temp 파일 없이 바이트 계측.

## 계획된 후속 로드맵

1. **Phase 21** ([`phases/21-stdin-upload.md`](phases/21-stdin-upload.md)): 커밋·푸시 후 Ubuntu/Windows CI
   확인 뒤 `complete` 전환 및 `v0.6.0` OIDC 배포.
2. _(보류)_ **Phase 22** ([`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)): 별도 요청 시 재개.
3. 필요 시 `docs/releases/vX.Y.Z.md` 작성 후 OIDC npm 배포 및 GitHub Release 생성(별도 승인 필요).

## 검증과 안전 경계

- 일반 검증: `bun run format`, `bun run check` (`typecheck`, `lint`, `build`, `test`), `git diff --check`
- 실제 MYBOX 테스트: `MYBOX_PAT=... bun run test:integration` (mutation은 `/myboxctl-integration-test/`
  아래 unique child로 제한)
- `git commit`, `git push`, `git tag`, `npm publish`, GitHub Release 생성, live mutation은 서로 다른
  승인 범위로 취급한다.
- PAT, Authorization header, upload/download URL과 token은 출력·로그·문서에 남기지 않는다.

## 기준 문서

- 범위와 phase 순서: [`PLAN.md`](PLAN.md)
- 현재 상태: [`PROGRESS.md`](PROGRESS.md)
- 문서 구조: [`README.md`](README.md)
- CLI 계약: [`reference/cli-contract.md`](reference/cli-contract.md)
- MYBOX API 관찰: [`reference/mybox-api.md`](reference/mybox-api.md)
- 과거 결정/완료 phase 색인: [`reference/project-history.md`](reference/project-history.md)

## 로컬 시작

```bash
git status -sb
bun install --frozen-lockfile
bun run check
```

다음 세션에서는 보류된 [`phases/21-stdin-upload.md`](phases/21-stdin-upload.md) / [`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md) 또는 릴리스 준비 중 요청된 작업을 진행한다.
