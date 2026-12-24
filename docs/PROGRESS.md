# Progress

이 문서는 프로젝트의 현재 상태와 phase 상태의 단일 기준이다. 과거의 상세 실행 기록은
[`reference/project-history.md`](reference/project-history.md)와 각 phase 문서, Git history를 참조한다.

## 현재 상태

- 마지막 완료 phase: `Phase 26 Read-only Preflight`
- 활성 구현 phase: `Phase 21 stdin Upload`
- 다음 후보 phase: `Phase 21 stdin Upload` 완료 후 보류된 `Phase 22 Homebrew Tap` 또는 릴리스 준비
- 전체 상태: `in_progress`
- 배포: npm(Node 기반) 단독 배포를 사용한다. 현재 npm `latest`는 `v0.5.0`(commit `98a9091`,
  Phase 19–20·23–26 포함)이며, Phase 22에서 standalone 부활 없이 Node 기반 Homebrew tap을 계획한다.
- npm 배포 인증: GitHub Actions OIDC Trusted Publishing으로 전환 완료(기존 `NPM_TOKEN`과 로컬
  `_authToken` 폐기). 배포는 `.github/workflows/publish-npm.yml` OIDC 경로로만 수행한다.
- 최신 로컬 검사(Phase 21 구현 후): `bun run check` 429 pass, 59 skip(opt-in live/probe), 0 fail;
  로컬 macOS `local-transfer-contract` 129 pass / 0 fail(18 files, `macos-latest` CI 대체);
  `docs/releases/v0.6.0.md` `verify:release-notes` 통과; `bun run format` 및 `git diff --check` 통과;
  live stdin acceptance(`test/integration/upload.test.ts` `-t "uploads a small stdin stream"`) 1 pass(64.85s) 통과
  (Ubuntu/Windows CI는 push 후 확인 필요)
- 최근 housekeeping: 의존성 최신화(`commander@15.1.0`, `zod@4.6.7`, `@biomejs/biome@2.6.11`,
  `@types/bun@1.5.0`, `prettier@3.10.3`, `typescript@7.1.2`, `packageManager: bun@1.4.5`),
  `README.md`/`README.ko.md` 간결화, `AGENTS.md`/문서/에이전트 스킬 계약 정합성 정리.

## Phase 상태

| Phase                             | 상태        | 현재 근거                                                                                          | 문서                                                                                             |
| --------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 00 API contract                   | complete    | contract probe와 API ledger 완료                                                                   | [`phases/00-api-contract.md`](phases/00-api-contract.md)                                         |
| 01 Foundation                     | complete    | config/error/output/client와 fake HTTP 검증 완료                                                   | [`phases/01-foundation.md`](phases/01-foundation.md)                                             |
| 02 Read commands                  | complete    | path, resolver, stat, list 검증 완료                                                               | [`phases/02-read-commands.md`](phases/02-read-commands.md)                                       |
| 03 Ensure directory               | complete    | ensure-dir와 shared search limiter 검증 완료                                                       | [`phases/03-ensure-dir.md`](phases/03-ensure-dir.md)                                             |
| 04 Upload                         | complete    | streaming, resume, overwrite와 acceptance 완료                                                     | [`phases/04-upload.md`](phases/04-upload.md)                                                     |
| 05 Put                            | complete    | decision policy와 metadata flow 검증 완료                                                          | [`phases/05-put.md`](phases/05-put.md)                                                           |
| 06 Delete                         | complete    | delete, ID reconcile와 limiter 검증 완료                                                           | [`phases/06-delete.md`](phases/06-delete.md)                                                     |
| 07 Hardening                      | complete    | CI와 통합 live acceptance 완료                                                                     | [`phases/07-hardening.md`](phases/07-hardening.md)                                               |
| 08 Official API alignment         | complete    | 공식 API correction과 live acceptance 완료                                                         | [`phases/08-official-api-alignment.md`](phases/08-official-api-alignment.md)                     |
| 09 Download                       | complete    | targeted probe, 3-OS 검증과 live acceptance 완료                                                   | [`phases/09-download.md`](phases/09-download.md)                                                 |
| 10 Cross-implementation hardening | complete    | path/delete/Unicode hardening과 live probe 완료                                                    | [`phases/10-cross-implementation-hardening.md`](phases/10-cross-implementation-hardening.md)     |
| 11 Distribution & Release         | complete    | native smoke와 release 경계 검증 완료                                                              | [`phases/11-distribution-release.md`](phases/11-distribution-release.md)                         |
| 12 Cross-platform Unicode names   | complete    | 3-OS local 검증과 Unicode live probe 완료                                                          | [`phases/12-cross-platform-unicode-filenames.md`](phases/12-cross-platform-unicode-filenames.md) |
| 13 Observability & test latency   | complete    | event 출력, limiter 계측과 live acceptance 완료                                                    | [`phases/13-observability-and-test-latency.md`](phases/13-observability-and-test-latency.md)     |
| 14 CLI UX & Agent Contract        | complete    | canonical surface와 versioned output contract 완료                                                 | [`phases/14-cli-ux-and-agent-contract.md`](phases/14-cli-ux-and-agent-contract.md)               |
| 15 Recursive folder transfer      | complete    | local 구현, 3-OS matrix, live round-trip과 failure-path 회귀 완료                                  | [`phases/15-recursive-folder-transfer.md`](phases/15-recursive-folder-transfer.md)               |
| 16 npm Trusted Publishing         | complete    | Trusted Publisher 등록, 첫 OIDC publish·provenance·설치 smoke 및 기존 token 폐기 완료              | [`phases/16-npm-trusted-publishing.md`](phases/16-npm-trusted-publishing.md)                     |
| 17 GitHub Release Notes           | complete    | `v0.4.0` 배포에서 note 검증, npm publish와 GitHub Release 생성·본문 일치 확인 완료                 | [`phases/17-github-release-notes.md`](phases/17-github-release-notes.md)                         |
| 18 Remote Rename & Move           | complete    | probe·fake HTTP/CLI 회귀·live acceptance 통과; live root destination 미검증                        | [`phases/18-remote-rename-move.md`](phases/18-remote-rename-move.md)                             |
| 19 Automatic Failure Diagnostics  | complete    | config opt-in, bounded buffer, retention과 Ubuntu/macOS/Windows CI matrix 통과                     | [`phases/19-automatic-failure-diagnostics.md`](phases/19-automatic-failure-diagnostics.md)       |
| 20 Recursive Upload Resume        | complete    | checkpoint schema·lock·재개 orchestration과 CLI 구현; 로컬·3-OS CI·live resume 통과                | [`phases/20-recursive-upload-resume.md`](phases/20-recursive-upload-resume.md)                   |
| 21 stdin Upload                   | in_progress | spool·upload 연결·CLI/Node·로컬 macOS 대체 검증·live stdin acceptance 통과; Ubuntu/Windows CI 대기 | [`phases/21-stdin-upload.md`](phases/21-stdin-upload.md)                                         |
| 22 Homebrew Tap                   | pending     | (보류) standalone 없는 npm tarball 기반 Node formula 계획                                          | [`phases/22-homebrew-tap.md`](phases/22-homebrew-tap.md)                                         |
| 23 Human Output Polish            | complete    | 로컬 시간대(KST), `list` 정렬/색상, `GiB`/download 바 통일, checkpoint human 피드백                | [`phases/23-human-output-polish.md`](phases/23-human-output-polish.md)                           |
| 24 Agent Error Contract           | complete    | 도메인 `error.code` 일관화, `MYBOX_JSON=1`, `CommandName`/계약 소소한 불일치 정리                  | [`phases/24-agent-error-contract.md`](phases/24-agent-error-contract.md)                         |
| 25 List Filtering & Sorting       | complete    | `list --type/--sort/--reverse/--limit` 및 `totalCount`/`truncated` 컨텍스트 제한 구현·검증 완료    | [`phases/25-list-filtering-and-sorting.md`](phases/25-list-filtering-and-sorting.md)             |
| 26 Read-only Preflight            | complete    | `status [--json]` 및 `upload`/`download`/`delete`/`rename`/`move` `--dry-run` 구현·검증 완료       | [`phases/26-preflight-status-and-dry-run.md`](phases/26-preflight-status-and-dry-run.md)         |

## 검증 경계

- 로컬: `bun run check`(typecheck, lint, build, test)와 `git diff --check`가 통과했다.
- 3-OS/CI: Ubuntu check와 macOS/Windows `local-transfer-contract` matrix가 Phase 20(CI run
  38753313182)까지 success로 검증됐다.
- live: Phase 18(`rename-move.test.ts` 6 pass)과 Phase 20(`recursive-upload-resume.test.ts` 1 pass,
  120.95s)을 포함해 `/myboxctl-integration-test/` 아래 unique child만 사용하는 live acceptance를
  통과했다. `rename`/`move`의 live root destination `/` 실이동과 429/응답 유실 reconcile은 fake HTTP
  test로만 검증했다.
- release: `v0.4.0`~`v0.5.0`이 OIDC publish와 GitHub Release 검증·설치 smoke를 완료했다.
  `v0.5.0`(tag `v0.5.0` → `98a9091`): `ensure-dir.test.ts` live 재실행 통과(`123.01s`), CI run
  `51060732971`(Ubuntu 24.04·Windows 통과, `macos-latest`는 러너 용량 큐 타임아웃으로 사용자 승인 하에
  스킵하고 로컬 macOS `bun run check` 410 pass로 대체), `publish-npm.yml` run `51066704786`
  (`publish` 46s·`release` 9s success), `slsa.dev/provenance/v1`·GitHub Release·임시 prefix 설치
  smoke(`0.5.0`) 확인 완료.

## 다음 작업

1. 보류된 `Phase 21 stdin Upload` / `Phase 22 Homebrew Tap` 재개.

## 상태 변경 규칙

- `PROGRESS.md`만 phase 상태를 소유한다.
- 상태 값은 `pending`, `in_progress`, `blocked`, `complete`만 사용한다.
- 검증이 빠졌거나 실패한 phase는 `complete`로 표시하지 않는다.
- `HANDOFF.md`에는 현재 이어받기에 필요한 문맥만 두고, 과거 일지는 남기지 않는다.
