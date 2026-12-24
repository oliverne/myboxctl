# CLI contract

이 문서는 `myboxctl`의 versioned public CLI contract다. API 응답 구조가 바뀌어도 이 문서의
`schemaVersion`을 명시적으로 올리지 않는 한 자동화 호출자가 의존하는 출력 규칙을 바꾸지 않는다.

## 공통 규칙

- 인자 없이 실행하면 root help를 stdout에 출력하고 exit 0으로 종료한다. 이 경로는 설정이나 PAT를
  읽거나 MYBOX API를 호출하지 않는다.
- 원격 경로는 `/`로 시작하는 absolute path다. `.`/`..`, glob, remote cwd는 지원하지 않는다.
- 새 원격 이름은 NFC로 저장하고, Unicode-equivalent mutation 충돌은 임의 선택하지 않고 실패한다.
- 로컬 경로는 사용자가 입력한 spelling 그대로 사용한다.
- 모든 명령은 `--json`을 지원한다. `--json`은 stdout에 마지막 newline을 포함한 JSON document 하나만
  출력하고 stderr는 비운다.
- `MYBOX_JSON` 환경 변수(`1` 또는 `true`)로 서브프로세스 세션 전체에서 기본 JSON 모드를 켤 수 있다.
  우선순위는 `--json`(항상 JSON) → `MYBOX_JSON`(`1`/`true` → JSON, `0`/`false`/미설정 → human)이다.
  `--help`, `-h`, `--version`, `-V`는 기존처럼 텍스트 출력을 유지한다. 그 외 잘못된 `MYBOX_JSON` 값은
  `invalid-arguments`(exit 2, `CONFIG_INVALID`)로 실패한다.
- `--json --verbose`를 사용하면 최종 envelope는 stdout에 하나, 안전한 progress/warning event JSONL은
  stderr에 출력한다. `--quiet`는 실행 event만 숨긴다. `--verbose`와 `--quiet`는 함께 쓸 수 없다.
- PAT, `Authorization` header, upload/download URL과 query token은 어느 stream에도 출력하지 않는다.
- `--diagnostic-log <file>`은 기존 path를 덮어쓰지 않고 실행별 JSONL을 기록한다. local path와 redaction된
  stack이 포함될 수 있으므로 공유 전에 검토한다.
- `config.json`에 `{"diagnostics":{"onError":true}}`를 설정하면 실패한 실행만 자동 진단 JSONL로
  남긴다. 기본값은 `false`이고 성공 실행은 파일을 만들지 않는다. 자동 로그는
  `${XDG_STATE_HOME}/myboxctl/diagnostics/`(XDG 값이 없으면 `~/.local/state/myboxctl/diagnostics/`)에
  최근 20개만 유지한다. human 실패는 stderr에 `Diagnostic log: <path>` 한 줄을, JSON 실패 envelope는
  optional `diagnosticLogPath` field를 추가한다. `--diagnostic-log`를 지정하면 자동 로그를 만들지 않는다.
- 성공/실패의 exit code는 다음과 같다.

| Code | 의미                                                |
| ---- | --------------------------------------------------- |
| 0    | 성공 (`skipped`, `existing`, `already-absent` 포함) |
| 2    | argument/config/remote path 오류                    |
| 3    | 인증 또는 권한 실패                                 |
| 4    | 원격 또는 필요한 대상이 없음                        |
| 5    | type/conflict/remote-newer 충돌                     |
| 6    | 네트워크 또는 MYBOX API 실패                        |
| 7    | 로컬 파일 시스템 또는 업로드 중 파일 변경 실패      |
| 8    | rate limit 또는 재시도 소진                         |
| 70   | 분류하지 못한 내부 오류                             |

## JSON envelope

모든 성공 결과는 다음 공통 shape를 사용한다.

```json
{
  "schemaVersion": 1,
  "ok": true,
  "command": "list",
  "action": "listed",
  "data": {}
}
```

실패 결과는 다음 shape를 사용하며 nullable field도 항상 존재한다.

```json
{
  "schemaVersion": 1,
  "ok": false,
  "command": "info",
  "error": {
    "kind": "not-found",
    "message": "The remote resource was not found.",
    "retryable": false,
    "code": null,
    "requestId": null,
    "retryAfterMs": null
  }
}
```

mutation이 시작됐거나 응답 유실로 결과가 불확실한 폴더 전송 실패는 기존 필드에
`error.partialTransfer`를 추가한다. `direction`, 양쪽 root path, `rootCreated`, 완료한 file/folder/byte 수,
지원용 parent folder 수와 `mutationMayHaveOccurred`를 포함하며 완료 path 목록은 출력하지 않는다.

자동 실패 진단이 활성화된 경우 실패 envelope는 optional `diagnosticLogPath` field를 추가한다. 이 field는
성공 envelope에는 존재하지 않는다.

checkpoint를 사용하는 recursive upload가 실패해 checkpoint file이 남아 있으면 실패 envelope는 optional
`resumeCheckpointPath` field를 추가한다. 이 path는 checkpoint와 local lock 중 checkpoint를 가리키며,
`--resume <file>`로 재개할 때 그대로 사용한다.

공통 resource shape는 다음과 같다.

```ts
type Resource = {
  resourceId: string | null;
  path: string;
  name: string;
  type: "file" | "folder";
  sizeBytes: number | null;
  modifiedAt: string | null; // UTC ISO 8601
};
```

`sizeBytes`는 byte 단위이며 folder와 API가 시간을 주지 않는 resource는 `null`이다. `type`은 항상
소문자다. `action`은 명령별로 `status: checked`, `list: listed`, `info: found`, `mkdir: created|existing`,
`upload: uploaded|overwritten|skipped`, `download: downloaded`, `delete: deleted|already-absent`,
`rename: renamed|unchanged`, `move: moved|unchanged`로 고정한다. `--dry-run`을 지정한 변경 명령은
항상 `action: "planned"`를 반환한다.

### 도메인 `error.code`

MYBOX API 오류는 서버 응답 `code`를 전달하며, 로컬/도메인 오류는 아래 `UPPER_SNAKE_CASE` 코드를
반환한다(미분류 오류는 `null`).

| Code                           | 의미                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `PAT_MISSING`                  | `MYBOX_PAT` 또는 credentials 파일이 없거나 비어 있음                                                                        |
| `CONFIG_INVALID`               | 설정 파일, 환경 변수(`MYBOX_JSON`/`MYBOX_PLAN`/`MYBOX_TIMEZONE` 등) 또는 `--tz` 값이 유효하지 않음                          |
| `LOCAL_FILE_EXISTS`            | 덮어쓰기 옵션 없이 로컬 대상 파일/폴더가 이미 존재함                                                                        |
| `RECURSIVE_REQUIRED`           | 폴더 `upload`/`download`에 `--recursive`가 누락됨                                                                           |
| `DESTINATION_DIR_MISSING`      | 원격/로컬 destination 디렉터리 또는 parent가 존재하지 않음                                                                  |
| `DESTINATION_NOT_DIRECTORY`    | 디렉터리로 지정된 destination 또는 parent가 파일/symlink임(일반 exit 5, 로컬 parent exit 7, recursive upload parent exit 4) |
| `TARGET_IS_DIRECTORY`          | 파일 대상 위치 또는 `mkdir` 대상에 폴더가 이미 존재함                                                                       |
| `TARGET_IS_FILE`               | 폴더 대상 위치에 파일이 이미 존재함                                                                                         |
| `ROOT_OPERATION_FORBIDDEN`     | 루트 `/`에 대해 허용되지 않은 작업(`delete`/`rename`/`move`/`upload`/`download`)                                            |
| `REMOTE_NEWER`                 | 원격 파일이 tolerance(2초)를 넘어 로컬보다 최신임                                                                           |
| `REMOTE_TYPE_CONFLICT`         | `put` 대상 위치에 원격 폴더가 존재함                                                                                        |
| `FILE_TOO_LARGE`               | 파일 크기가 `maxFileBytes`를 초과함                                                                                         |
| `REMOTE_CHANGED`               | 전송 중 원격 파일/폴더가 변경됨                                                                                             |
| `UNICODE_NAME_COLLISION`       | 같은 parent에 NFC 기준 동등한 이름의 복수 resource가 존재함                                                                 |
| `PORTABLE_NAME_COLLISION`      | 재귀 전송 tree 내 NFC·소문자 기준 이름 충돌                                                                                 |
| `NAME_NOT_SINGLE_COMPONENT`    | `rename`의 `new-name`에 경로 구분자가 포함됨                                                                                |
| `NAME_INVALID`                 | `rename`의 `new-name`이 빈 값, `.`, `..` 또는 C0/DEL 포함                                                                   |
| `NON_PORTABLE_NAME`            | 이름이 끝 공백/점, Windows 금지 문자 또는 예약 basename을 포함함                                                            |
| `NAME_CONFLICT`                | `rename`/`move` 대상에 NFC 기준 동일 이름의 다른 resource 존재                                                              |
| `MUTATION_UNCONFIRMED`         | `rename`/`move` POST 이후 `resourceId` 기반 reconcile로 확정 불가                                                           |
| `FOLDER_CREATION_UNCERTAIN`    | 재귀 업로드 중 폴더 생성 결과를 확정할 수 없음                                                                              |
| `DOWNLOAD_CONTENT_FAILED`      | signed download URL 본문 스트림 수신 실패                                                                                   |
| `RATE_LIMIT_STATE_UNAVAILABLE` | 공유 rate limit 상태 파일 접근/잠금 실패                                                                                    |
| `CHECKPOINT_*` / `RESUME_*`    | 재귀 업로드 checkpoint 생성·잠금·재개 검증·불확실성 오류                                                                    |
| `STDIN_IS_TTY`                 | `upload -`를 파이프/리다이렉션 없이 interactive TTY에서 실행함                                                              |
| `STDIN_INTERRUPTED`            | `upload -` 스트림 읽기 중 `SIGINT`/abort로 중단됨                                                                           |
| `API_RESPONSE_INVALID`         | MYBOX API 응답 스키마 또는 계약 불일치                                                                                      |

## 명령

### `list [remote-path]` (alias: `ls`)

경로를 생략하면 `/`의 direct children을 표시한다. 대상이 file이면 해당 resource 한 개를 같은 row
shape로 반환한다. missing은 exit 4다. JSON의 `command`는 alias를 사용해도 항상 `list`다.

- `--type <file|folder>`: 지정한 종류만 필터링한다. 그 외 값은 exit 2다.
- `--sort <name|modified|size>`: 항상 folder 그룹 우선·file 그룹 후순위를 유지한 채 각 그룹 내부를
  정렬한다(`null`은 항상 그룹 끝). 동률이면 `name` → `resourceId` code-point 오름차순으로 tie-break한다.
- `--reverse`: 그룹 내 주 정렬 키의 비교 방향만 반전한다(folder 우선·`null` 끝 배치는 유지).
- `--limit <n>`: 양의 정수(`>= 1`)개만 반환한다. `0`, 음수, 비정수는 exit 2다.
- JSON `data`는 `path`, `resources`, `totalCount`(필터 적용 후·`--limit` 적용 전 개수),
  `truncated`(`resources.length < totalCount`)를 항상 포함한다.
- human 출력은 `--limit`으로 절단된 경우 하단에 `N of M items` 형태로 전체 건수를 표시한다.

### `info <remote-path>`

file 또는 folder의 정보를 반환한다. `/`는 `resourceId: null`, `sizeBytes: null`, `modifiedAt: null`인
root folder다. missing은 성공 결과가 아니라 exit 4 failure다.

### `mkdir [-p|--parents] <remote-directory>`

기본 모드는 parent가 이미 존재할 때 한 단계만 만들고, target이 이미 있으면 exit 5다. `-p` 또는
`--parents`는 누락된 parent를 계층적으로 만들고 target이 이미 있어도 `action: "existing"`으로 성공한다.
중간 component가 file이면 exit 5다. `/`와 `-p`는 이미 존재하는 root로 성공한다.

### `upload <local-path> [remote-destination] [--recursive]`

기존 directory destination에는 local basename을 붙이고, destination을 생략하거나 `/`를 주면
`/<local-basename>`을 사용한다. trailing `/`는 directory intent다. intent가 있는 missing directory는
`--mkdir` 없이는 exit 4이며, intent가 없는 missing path는 정확한 새 file path다.

`<local-path>`가 정확히 `-`이면 stdin upload 모드로 동작하며, `<remote-file>` exact file destination이
필수다(생략, `/`, trailing `/` 거부). interactive TTY(`STDIN_IS_TTY`)와 `--recursive`, `--checkpoint`,
`--resume` 조합은 exit 2로 거부한다. stdin은 OS 임시 파일(`0600`)에 bounded-memory로 spool한 뒤 기존
upload 정책(`--mkdir`, `--force`, `--dry-run`, `maxFileBytes`)을 적용하고 종료 시 임시 파일을 정리한다.

size와 modified time을 비교하는 안전한 조건부 업로드다. 같은 metadata는 `skipped`, local이 변경되었거나
없으면 `uploaded`/`overwritten`, remote가 tolerance(2초)를 넘어 더 최신이면 `REMOTE_NEWER` conflict다.
`--force`는 file overwrite를 강제하고 `--mkdir`는 missing parent/directory destination을 만든다.
content hash 비교는 하지 않는다.

local path가 directory이면 `--recursive`가 필수다. 전체 manifest와 portable name을 mutation 전에
검증하고 빈 folder를 포함해 순차 전송한다. 기존 remote destination tree에는 병합하지 않으며 folder
upload와 `--force`는 함께 쓸 수 없다. transfer root와 child folder는 exclusive create한다. macOS가
생성하는 `._` 접두어의 AppleDouble metadata regular file은 recursive manifest에서 제외한다. 사용자가
단일 local file로 명시한 경로에는 이 자동 제외를 적용하지 않는다.

#### `--checkpoint <file>`와 `--resume <file>`

directory source와 `--recursive`에서만 쓸 수 있고 서로 배타적이다. `--checkpoint`는 새 JSON checkpoint를
exclusive create(0600)하고, `--resume`은 기존 checkpoint를 재개 상태로 열어 검증한 뒤에만 갱신한다.
checkpoint parent는 기존 실제 directory여야 한다. 동시 실행은 checkpoint 옆의 local lock으로 막고,
lock은 owner host와 process 생존이 증명될 때만 회수한다.

checkpoint는 schema version, local root realpath/identity, manifest fingerprint, remote root path/ID, 생성한
folder ID, 완료 file의 ID/parent/name/size/modified time과 단일 `inFlight` intent를 기록한다. PAT,
Authorization, upload/download URL과 request/response body는 저장하지 않는다. mutation 전에 `inFlight`를
commit하고 완료 결과를 확인한 뒤에만 completed set으로 옮긴다. 재개는 저장된 manifest/root ID가 모두
일치하고 완료 entry의 remote ID/path/metadata가 재검증될 때만 그 entry를 건너뛴다. in-flight 결과를
소유권으로 확정할 수 없거나 remote tree가 checkpoint 소유와 다르면 POST를 반복하지 않고
`api-unavailable`/`RESUME_UNCERTAIN` 또는 `conflict`로 실패한다.

성공하면 completed state를 commit한 뒤 checkpoint와 자신이 만든 lock만 지운다. 부분 실패는
checkpoint를 보존하고 JSON failure에 optional `resumeCheckpointPath`를 추가한다. 결과 data에는 resumed
실행의 `filesSkipped`/`foldersSkipped`/`bytesSkipped`, `checkpointPath`, `resumed`가 additive로 포함된다.

### `download <remote-path> [local-destination] [--recursive]`

destination을 생략하거나 `.`을 주면 `./<remote-basename>`을 사용한다. 기존 local directory에는
basename을 붙이고, 그 외 path는 정확한 file destination이다. trailing separator인데 directory가 없으면
실패하며 local parent directory는 자동 생성하지 않는다. 기존 regular file은 `--overwrite` 없이는
exit 5다. 전송은 임시 파일에 한 뒤 metadata와 byte count를 확인하고 atomic commit한다.

remote path가 folder이면 `--recursive`가 필수다. `/` 전체 download, 기존 local tree merge와
`--overwrite` 조합은 거부한다. 전체 remote manifest를 먼저 만든 뒤 빈 folder와 file을 순차 생성하고,
완료 후 topology와 file metadata를 다시 검증한다.

재귀 전송 이름은 separator, C0/DEL, Windows 금지 문자, 끝의 ASCII space/dot, Windows 예약 basename을
거부한다. 같은 parent 아래 NFC 후 소문자 collision도 거부한다. symlink와 non-regular local entry를
따르지 않으며 source/destination ancestor identity가 달라지면 중단한다.

### `delete [--ignore-missing] <remote-path>`

file 또는 folder를 MYBOX trash로 이동한다. folder는 subtree 전체가 함께 이동한다. missing은 기본 exit 4,
`--ignore-missing`일 때만 `action: "already-absent"`와 exit 0이다. `/` 삭제는 항상 exit 2다.

### `rename <remote-path> <new-name>`

같은 parent 안에서 file 또는 folder의 basename만 바꾼다. `resourceId`는 유지된다. 현재 이름과
정확히 같으면 mutation 없이 `action: "unchanged"`로 성공한다.

`new-name`은 path가 아닌 단일 component다. 빈 값, `.`, `..`, `/` 또는 `\`, C0/DEL과 portable 금지
문자(trailing space/dot, Windows 금지 문자와 예약 basename)는 mutation 전에 exit 2다. 이름은 보낸
그대로 전송하며 NFC로 자동 변환하지 않는다.

구조적 거부는 `error.code`로 구분한다. separator가 있으면 `NAME_NOT_SINGLE_COMPONENT`이고 메시지가
`myboxctl move` 대안을 안내한다. 빈 값, `.`, `..`, C0/DEL은 `NAME_INVALID`, portable 금지 문자는
`NON_PORTABLE_NAME`이다. 위치까지 바꾸려면 `move`를 따로 호출한다.

같은 parent에 NFC 기준으로 같은 이름의 다른 resource가 있으면 `NAME_CONFLICT` exit 5이며 아무것도
바꾸지 않는다. 성공하면 `data`에 `path`, `newPath`, `resourceId`, `type`을 반환한다.

### `move <remote-path> <destination-directory>`

basename을 유지한 채 file 또는 folder를 기존 directory로 옮긴다. `resourceId`는 유지된다. destination의
trailing `/` 유무와 관계없이 directory로만 해석하며, destination이 이미 존재해야 한다. `/`는 허용한다.

같은 parent로 옮기면 mutation 없이 `action: "unchanged"`로 성공한다. source가 자기 자신 또는 자기
descendant 아래로 가는 요청, 존재하지 않거나 directory가 아닌 destination은 mutation 전에 실패한다
(각각 exit 2, exit 4, exit 5). destination에 NFC 기준으로 같은 이름의 다른 resource가 있으면
`NAME_CONFLICT` exit 5다.

`rename`과 `move`는 한 endpoint만 호출하며 mutation 결과를 반복하지 않고 `resourceId`로 확인한다.
성공 postcondition은 resolver가 확정한 실제 canonical spelling 경로로 검사한다. timeout, 5xx, 429
또는 잘못된 성공 body로 결과가 불확실하면 POST를 반복하지 않고 이전/새 path를 같은 ID로 조회해
reconcile하며, 확정할 수 없으면 exit 6의 `MUTATION_UNCONFIRMED`다. `move`의 destination은 mutation용
canonical resolver로 해석해 Unicode-equivalent fallback, canonical 충돌과 중간 file component를
검사하고 실제 folder spelling과 ID로 이동한다. descendant 거부도 resolver가 선택한 실제 component
spelling으로 다시 확인한다. 전용 destination root는 `GET /v1/search/resources/folders?path=/`의 단일
record를 사용한다.

### `status`

`GET /v1/drive/storage`로 PAT 인증 유효성, 적용 요금제·rate limit, 스토리지 용량과 `maxFileBytes`,
`diagnosticsOnError`를 읽기 전용으로 조회한다. PAT 미설정은 exit 2(`PAT_MISSING`), 401/403은 exit
3(`authentication`)으로 실패하며 PAT·credentials 경로·`Authorization` 등 민감 정보는 출력하지 않는다.
성공 `action`은 `"checked"`이며 `data`는 `authenticated: true`, `plan`, `isDefaultPlan`,
`rateLimits`(`searchRequestsPerMinute`, `deleteRequestsPerMinute`, `otherRequestsPerMinute`,
`downloadUrlsPerDay`), `storage`(`quotaBytes`, `usedBytes`, `availableBytes`, `maxFileBytes`),
`diagnosticsOnError`를 포함한다.

### `--dry-run` (`upload`, `download`, `delete`, `rename`, `move`)

실제 원격 `POST`/`PUT`/`DELETE`, `runEnsureDir`, `createDownloadUrl`, 로컬 파일·checkpoint/lock 생성을
0회로 유지하면서 preflight 충돌(`REMOTE_NEWER`, `LOCAL_FILE_EXISTS`, `NAME_CONFLICT`, `FILE_TOO_LARGE`,
`not-found` 등)을 검증한다. `--dry-run`과 `--checkpoint`/`--resume` 조합은 exit 2(`invalid-arguments`)로
거부한다.

성공 시 top-level `action`은 `"planned"`로 고정하고 `data`에 `dryRun: true`와
`plannedAction`(`"uploaded"`, `"overwritten"`, `"skipped"`, `"downloaded"`, `"deleted"`,
`"already-absent"`, `"renamed"`, `"moved"`, `"unchanged"`)을 포함한다. `--recursive`는 전체
manifest(`filesPlanned`, `foldersPlanned`, `bytesPlanned`, 업로드는 `excludedAppleDoubleFiles`)를 함께
반환한다.

## Human output

`--json` 없이 실행하면 self-describing한 출력이 나온다. `list`는 `TYPE SIZE MODIFIED NAME` table과
빈 결과의 `No items in ...` 문장을 사용하고(`SIZE` 우측 정렬, folder 이름 끝 `/`), `info`는
`Path/Type/Size/Modified` key/value를 사용한다. 용량은 `0 B`~`GiB` 공백 형식으로 표시한다.
`list`/`info`의 수정 시각은 `--tz <IANA|UTC>` → `MYBOX_TIMEZONE` → `config.json`의 `timezone` →
시스템 로컬 시간대 순으로 결정한다(`Asia/Seoul`→`KST`, `UTC`/`Etc/UTC`→`UTC`, 그 외 `timeZoneName: "short"`).
유효하지 않은 시간대는 원격 호출 전 exit 2로 거부한다. TTY이고 `NO_COLOR`가 비어 있거나 미설정일 때만
folder/경고/오류에 최소 ANSI 색상을 적용하며, non-TTY와 `--json`에는 ANSI escape를 출력하지 않는다.
mutation과 download는 `Created`, `Uploaded`, `Updated`, `Skipped`, `Downloaded`, `Deleted`,
`Folder moved to trash`, `Already absent`, `Renamed <old> -> <new>`, `Moved <old> -> <new>`,
`Already named <path>`, `Already in destination: <path>` 형식의 짧은 문장을 사용한다(`--resume` 성공
시 건너뛴 file/folder 수를 함께 표시). 오류는 stderr의 `Error:`와 필요한 `Code:`, `Request ID:`,
`Retry after:`로 한 번만 출력하며, 복구 가능한 checkpoint 실패에는 `Checkpoint:`와 `--resume` 안내를,
`RESUME_UNCERTAIN`에는 원격 수동 확인 안내를, 비재개 오류(`CHECKPOINT_EXISTS`/`LOCKED`/`COMPLETED`/
`INVALID`)에는 `--resume` 안내 없이 출력한다. 부분 전송은 완료 count와 mutation 불확실성을 추가로
알린다.

## Presentation option 위치

`--json`, `--verbose`, `--quiet`, `--diagnostic-log`는 root 또는 subcommand 앞/뒤 어느 위치에도 둘 수 있으며 의미가 같다.
예를 들어 `myboxctl --json list /`와 `myboxctl list / --json`은 같은 machine mode다.

## 요금제와 처리량

`MYBOX_PLAN` → XDG 지원 `config.json`의 `plan` → 보수적 기본값 순서로 적용한다. 허용값은 `30GB`,
`80GB`, `180GB`, `330GB`, `2TB`, `5TB`, `10TB`, `20TB`다. 미설정 기본은 검색 10회/분, 삭제
60회/분, 기타 API별 60회/분과 다운로드 500회/일 참고값이다. 180GB 이상은 검색 30회/분, 삭제
240회/분이며 다운로드 참고값은 요금제에 따라 1,000~50,000회/일이다. 저장 API에서 요금제를 자동
감지하지 않는다.

재귀 upload 정상 경로는 file마다 예약과 완료 detail을 한 번씩 사용하고, download는 file마다 detail
두 번과 URL 발급 한 번을 사용한다. download manifest의 예상 file 수가 일 한도 참고값보다 많으면
warning을 내지만 차단하거나 잔여 quota/reset 시각을 추측하지 않는다. 부분 실패 뒤에는 완료 파일을
확인해 단일 파일로 받거나 충분한 quota가 있을 때 새 destination으로 전체 전송한다.
