# Current handoff

## 인수 목적

Phase 00–20 및 **Phase 23–25** 구현을 완료했다. 미구현 Phase 21–22는 보류했고, Phase 26은
`pi` (`opencode-go / claude-haiku-5-5`) 독립 리뷰 및 코드베이스 교차 검증 반영 후 대기 중이다.
전체 phase 상태와 상세 검증 수치는 [`PROGRESS.md`](PROGRESS.md)가 소유한다.

## 현재 상태

- 작업 경로: `/Users/oliverne/Projects/myboxctl`
- 작업 브랜치: `main` (`HEAD` `5519087` 기반 워킹 트리 변경, `origin/main`과 동기화 상태 — `git push`
  미실행)
- Phase 00–20, 23–25: `complete`
- Phase 21–22: `pending` (보류)
- Phase 26: `pending` (구현 대기, 다음 작업: **Phase 26**)
- 현재 npm `latest`: `@oliverne/myboxctl@0.4.2` (Phase 19–20, 23–25 변경분은 미배포; OIDC
  Trusted Publishing + GitHub Release 자동 생성 사용)
- 최신 로컬 검증(Phase 25 완료 기준): `bun run format`, `bun run check` 402 pass / 58 skip(opt-in
  live/probe) / 0 fail, `git diff --check` 통과

## 구현된 현재 계약

canonical command는 `list`(`ls`), `info`, `mkdir`, `upload`, `download`, `delete`, `rename`, `move`다.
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

## 계획된 후속 로드맵

1. **Phase 26** ([`phases/26-preflight-status-and-dry-run.md`](phases/26-preflight-status-and-dry-run.md)):
   `status [--json]`(`quotaBytes`/`usedBytes`/`availableBytes`/`maxFileBytes`) 및 `--dry-run`
   (`action: "planned"`, `createDownloadUrl`/`runEnsureDir` 0회, `--checkpoint`/`--resume` 조합 거부).
2. _(보류)_ **Phase 21** ([`phases/21-stdin-upload.md`](phases/21-stdin-upload.md)) / **Phase 22**
   ([`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)): 별도 요청 또는 Phase 26 완료 후
   재개.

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

다음 세션에서는 [`phases/26-preflight-status-and-dry-run.md`](phases/26-preflight-status-and-dry-run.md)를 기준으로
`docs/PROGRESS.md`에서 Phase 26만 `in_progress`로 바꾼 뒤 구현·검증한다.

### 다음 세션 재개 요청문

```text
docs/HANDOFF.md와 docs/PROGRESS.md, docs/phases/26-preflight-status-and-dry-run.md를 읽고 Phase 26 구현을 시작해줘. docs/PROGRESS.md에서 Phase 26만 in_progress로 전환한 뒤 진행하고, 완료 후 bun run format, bun run check, git diff --check로 검증해줘. (git push 및 npm publish는 별도 승인 전 실행하지 마세요.)
```
