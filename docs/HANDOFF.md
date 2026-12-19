# Current handoff

## 인수 목적

Phase 00–20 구현과 필수 로컬·CI·live 검증을 모두 완료했고, 최근 housekeeping(의존성 업그레이드,
README 간결화, `AGENTS.md` 및 문서/스킬 정합성 정리)을 마쳤다. 다음 계획 phase는 **Phase 21 stdin
Upload**다. 전체 phase 상태와 상세 검증 수치는 [`PROGRESS.md`](PROGRESS.md)가 소유한다.

## 현재 상태

- 작업 브랜치: `main`
- Phase 00–20: 모두 `complete`
- Phase 21–22: 모두 `pending` (다음 순서: Phase 21 stdin Upload)
- 현재 npm `latest`: `@oliverne/myboxctl@0.4.2` (standalone/Scoop/install script 경로 폐기, OIDC
  Trusted Publishing + GitHub Release 자동 생성 사용)
- 최신 로컬 검증: `bun run check` 355 pass, 58 skip(opt-in live/probe), 0 fail; `bun run format` 및
  `git diff --check` 통과
- 최근 housekeeping 반영 사항:
  - 의존성 최신화: `commander@15.1.0`, `zod@4.6.7`, `@biomejs/biome@2.6.11`, `@types/bun@1.5.0`,
    `prettier@3.10.3`, `typescript@7.1.2`, `packageManager: bun@1.4.5`
  - `README.md` / `README.ko.md` 간결화 및 `AGENTS.md` 모듈 경계·계약/승인 규칙 보완
  - `docs/PLAN.md`, `docs/README.md`, `docs/architecture/overview.md`, `docs/reference/project-history.md`,
    `.agents/skills/myboxctl/`, `.github/workflows/ci.yml` 정합성 동기화

## 구현된 현재 계약

### CLI와 출력

canonical command는 `list`(`ls`), `info`, `mkdir`, `upload`, `download`, `delete`, `rename`, `move`다.
`--json`은 `schemaVersion: 1` envelope를 stdout에 내고, event는 stderr 정책을 따른다. 상세 계약은
[`reference/cli-contract.md`](reference/cli-contract.md)를 기준으로 한다.

- `rename` / `move`: `resourceId`를 유지하며 mutation 전 충돌·유효성(`NAME_NOT_SINGLE_COMPONENT`,
  `NAME_INVALID`, `NON_PORTABLE_NAME`, `NAME_CONFLICT`, 자기 자신/descendant 이동)을 검사한다.
  POST는 1회만 수행하고 응답 불확실 시 `resourceId`로 reconcile한다. 세부 계약은 API-15
  ([`reference/mybox-api.md`](reference/mybox-api.md)) 참고.
- Recursive transfer (`--recursive`): manifest 사전 검증, AppleDouble `._` 제외, 기존 tree 비병합,
  bounded-memory download, `error.partialTransfer` 보고.
- Recursive upload checkpoint (`--checkpoint` / `--resume`): exclusive JSON(0600) + `.lock`, 완료
  entry 재검증 skip, `inFlight` 불확실 시 `RESUME_UNCERTAIN` 중단, 실패 시 `resumeCheckpointPath`
  노출, 성공 시 자동 삭제.
- Automatic failure diagnostics (`diagnostics.onError: true`): 실패 시에만 `$XDG_STATE_HOME/myboxctl/diagnostics/`
  (또는 `~/.local/state/myboxctl/diagnostics/`)에 sanitized JSONL 저장(최근 20개 유지),
  `diagnosticLogPath` 노출. `--diagnostic-log`가 우선.

### Release notes와 배포

- `docs/releases/vX.Y.Z.md`에 사용자 영향 3~6개 bullet을 작성하고 `bun run verify:release-notes -- --tag vX.Y.Z`로
  검증한다. 작성 규칙은 [`releases/README.md`](releases/README.md), 절차는 [`operations/npm-release.md`](operations/npm-release.md)를 따른다.
- `publish-npm.yml`은 OIDC `publish` job(`contents: read`, `id-token: write`)과 `release` job
  (`contents: write`, `needs: publish`)으로 분리되어 있다.

## 계획된 후속 로드맵

1. **Phase 21** ([`phases/21-stdin-upload.md`](phases/21-stdin-upload.md)): unknown-size stdin을
   secure temp file에 spool한 뒤 단일 파일 업로드 (`upload - <remote-file>`).
2. **Phase 22** ([`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)): npm tarball과 Node를
   사용하는 personal Homebrew tap (`brew install oliverne/tap/myboxctl`).

built-in tar/zip은 구현하지 않고 Phase 21의 stdin upload와 외부 `tar`를 조합한다.

## 검증과 안전 경계

- 일반 검증: `bun run check` (`typecheck`, `lint`, `build`, `test`) 및 `git diff --check`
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
- 공식 API coverage: [`reference/official-api-audit.md`](reference/official-api-audit.md)
- 과거 결정/완료 phase 색인: [`reference/project-history.md`](reference/project-history.md)
- 다음 phase: [`phases/21-stdin-upload.md`](phases/21-stdin-upload.md),
  [`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)

## 로컬 시작

```bash
git fetch origin
git switch main
git pull --ff-only origin main
bun install --frozen-lockfile
bun run check
```

Phase 00–20은 모두 `complete`이고 `v0.4.2`가 npm `latest`로 배포됐다. 다음 작업은 Phase 21 stdin
Upload를 `in_progress`로 시작하는 것이다.
