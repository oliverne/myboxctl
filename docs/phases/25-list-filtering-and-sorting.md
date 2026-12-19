# Phase 25 — List Filtering, Sorting & Context Bounds

상태는 `docs/PROGRESS.md`가 소유한다. 이 문서는 대용량 폴더에서 사람이 원하는 항목을 빠르게 찾고
AI 에이전트가 컨텍스트 윈도우를 소진하지 않도록 `list` 출력을 필터·정렬·제한하는 계획과 완료
기준을 정의한다.

## 상태와 진입 조건

- 상태: `pending`
- 활성 phase: 없음
- Phase 20 완료 후 시작한다.
- 구현을 시작할 때 `docs/PROGRESS.md`에서 Phase 25만 `in_progress`로 변경한다.

## 목표

```bash
myboxctl list /agents/logs --type file --sort modified --reverse --limit 20 --json
```

기존 paginated direct-child 조회 결과를 결정적으로 필터링·정렬·절단해 사람과 에이전트 모두에게
예측 가능한 결과를 제공한다.

## Public CLI 계약

```text
list [remote-path] [--type <file|folder>] [--sort <name|modified|size>] [--reverse] [--limit <n>]
```

- 옵션을 지정하지 않으면 기존 동작(folder 우선, code-point 오름차순, 전체 반환)과 동일하다.
- `--type`: `file` 또는 `folder`만 허용하며 그 외 값은 exit 2다.
- 정렬 규칙(모든 `--sort` 모드 공통):
  - **항상 folder 그룹 우선, file 그룹 후순위**를 유지한다.
  - 각 그룹 내부에서 `--sort` 주 키로 비교한다:
    - `name`(기본): code-point 오름차순
    - `modified`: `modifiedAt` timestamp 오름차순(`null`은 항상 그룹 끝)
    - `size`: `sizeBytes` 오름차순(`null`은 항상 그룹 끝)
  - 주 키가 같으면 `name`(code-point 오름차순) → `resourceId`(code-point 오름차순)로 tie-break한다.
- `--reverse`: **그룹 내 주 정렬 키의 비교 방향만 반전**한다. folder 우선 그룹 순서와 `null`의
  그룹 끝 배치는 그대로 유지한다.
- `--limit <n>`: 양의 정수(`>= 1`)만 허용하며 `0`, 음수, 비정수는 exit 2다.
- JSON `data`: 기존 `path`, `resources`를 유지하고 `totalCount`(필터 적용 후·`--limit` 적용 전
  개수)와 `truncated`(`resources.length < totalCount`)를 **항상 포함되는 additive 필드**로
  제공한다.
- human 출력 하단: 절단된 경우 `10 of 243 items` 형태로 전체 건수를 함께 표시한다.

## 설계와 정책

- MYBOX Open API에 없는 서버측 정렬/필터 파라미터를 가정하지 않는다. 기존 `RemoteResolver.listChildren`
  pagination 및 shared search limiter 정책을 그대로 사용한다.
- 필터/정렬/절단은 `src/features/list.ts` 내 순수 함수로 분리해 unit test로 결정성을 고정한다.
- `totalCount`/`truncated` 상시 추가에 따라 기존 테스트 중 `data` 전체를 strict equal로 비교하는
  단정을 함께 갱신한다.

## 비범위

- 재귀 `find` 또는 전체 드라이브 검색
- glob/regex 패턴 매칭
- API pagination cursor의 외부 노출

## 구현 순서

### P25-A — 순수 필터·정렬·절단 로직

- `list.ts`에 옵션 검증과 순수 변환 함수(`filter`, `sort`, `limit`, tie-breaker, `null` 후순위,
  `--reverse`)를 구현하고 unit test를 작성한다.

### P25-B — CLI 옵션 및 JSON/human 출력 연결

- `cli.ts`에 `--type`, `--sort`, `--reverse`, `--limit`을 추가하고 `totalCount`/`truncated` 및 human
  요약을 연결한다.
- 기존 `list` 관련 테스트의 `data` 단정을 `totalCount`/`truncated` 포함 기준으로 갱신한다.

### P25-C — 테스트와 문서

- fake HTTP 및 CLI subprocess 테스트를 추가한다.
- `docs/reference/cli-contract.md`, `.agents/skills/myboxctl/`, `README.md`, `README.ko.md`를 갱신한다.

## 검증

```bash
bun run format
bun run check
git diff --check
```

## 완료 조건

- 옵션 없는 `list`의 정렬·리소스 출력과 기존 동작이 호환된다(`totalCount`/`truncated` additive
  포함).
- `--type`, `--sort`, `--reverse`, `--limit`의 경계값(folder 우선 유지, `null` 끝 배치, 잘못된 인자,
  0건)이 결정적이다.
- `--json`의 `totalCount`/`truncated`와 human 요약이 일치한다.
