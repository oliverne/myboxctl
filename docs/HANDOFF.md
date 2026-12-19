# Current handoff

## 인수 목적

Phase 00–20 구현과 housekeeping(커밋 `e673bc7`: 의존성 업그레이드, README 간결화, `AGENTS.md` 및
문서/스킬 정합성 정리)을 완료했다. 미구현 Phase 21–22는 보류했고, 사람 친화·에이전트 친화 개선
사항을 **Phase 23–26**으로 분리해 `pi` (`opencode-go / claude-haiku-5-5`) 독립 리뷰 및 코드베이스
교차 검증(12개 지적 반영)까지 마쳤다. 전체 phase 상태와 상세 검증 수치는 [`PROGRESS.md`](PROGRESS.md)가
소유한다.

## 현재 상태

- 작업 경로: `/Users/oliverne/Projects/myboxctl`
- 작업 브랜치: `main` (직전 커밋 `e673bc7`, 원격보다 앞서 있음 — `git push` 미실행)
- Phase 00–20: 모두 `complete`
- Phase 21–22: `pending` (보류)
- Phase 23–26: `pending` (독립 리뷰 반영 완료, 구현 대기)
- 현재 npm `latest`: `@oliverne/myboxctl@0.4.2` (Phase 19–20 변경분은 `main`에 반영, 미배포; OIDC
  Trusted Publishing + GitHub Release 자동 생성 사용)
- 최신 로컬 검증: `bun run format`, `bun run check` 355 pass / 58 skip(opt-in live/probe) / 0 fail,
  `git diff --check` 통과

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

## 계획된 후속 로드맵

1. **Phase 23** ([`phases/23-human-output-polish.md`](phases/23-human-output-polish.md)): 로컬 시간대
   (Asia/Seoul→KST 등, `--tz`는 `list`/`info` 전용), `list` 테이블 정렬/`/`/TTY `NO_COLOR` ANSI,
   `formatBytes`(공백 통일·`GiB`)/download 프로그레스 바 통일, checkpoint 분기별 human 피드백.
2. **Phase 24** ([`phases/24-agent-error-contract.md`](phases/24-agent-error-contract.md)): 도메인
   `error.code` 일관화(`ConfigError`·`normalizeError` 보존 포함), `MYBOX_JSON=1` 단일 `resolveJsonMode`,
   `CommandName`/`commandFromArgv`/`parseDiagnosticBootstrap`/`cli-contract.md` 정리.
3. **Phase 25** ([`phases/25-list-filtering-and-sorting.md`](phases/25-list-filtering-and-sorting.md)):
   `list --type/--sort/--reverse/--limit`(folder 우선 유지, `null` 끝 배치), `totalCount`/`truncated`
   상시 additive 제공.
4. **Phase 26** ([`phases/26-preflight-status-and-dry-run.md`](phases/26-preflight-status-and-dry-run.md)):
   `status [--json]`(`quotaBytes`/`usedBytes`/`availableBytes`/`maxFileBytes`) 및 `--dry-run`
   (`action: "planned"`, `createDownloadUrl`/`runEnsureDir` 0회, `--checkpoint`/`--resume` 조합 거부).
5. _(보류)_ **Phase 21** ([`phases/21-stdin-upload.md`](phases/21-stdin-upload.md)) / **Phase 22**
   ([`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)): 별도 요청 또는 Phase 23–26 완료 후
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

다음 세션에서는 Phase 23–26 중 진행할 phase 하나를 정해 `docs/PROGRESS.md`에서 해당 phase만
`in_progress`로 바꾼 뒤 시작한다(미지정 시 Phase 23부터 시작 여부 확인).
