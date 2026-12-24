# myboxctl

[English](https://github.com/oliverne/myboxctl/blob/main/README.md)

`myboxctl`은 NAVER MYBOX Open API를 얇게 감싼 작고 예측 가능한 파일 관리 CLI입니다.
터미널 직접 사용과 AI 에이전트 서브프로세스 호출을 함께 목표로 하며, sync 도구·SDK·MCP 서버·전체
API wrapper는 아닙니다. NAVER의 공식 제품은 아닙니다.

## 명령

| 명령          | 기능                                       |
| ------------- | ------------------------------------------ |
| `list` / `ls` | 폴더 내용 또는 단일 파일 조회              |
| `info`        | 특정 파일·폴더 메타데이터 조회             |
| `status`      | 인증·적용 요금제·스토리지 용량 상태 확인   |
| `mkdir`       | 원격 폴더 생성 (`-p` / `--parents`)        |
| `upload`      | 파일 또는 명시적인 재귀 폴더 tree 업로드   |
| `download`    | 파일 또는 명시적인 재귀 폴더 tree 다운로드 |
| `delete`      | 원격 파일·폴더를 MYBOX 휴지통으로 이동     |
| `rename`      | 원격 파일·폴더 이름 변경                   |
| `move`        | 원격 파일·폴더를 기존 폴더로 이동          |

## 설치

Node.js 20 이상이 필요합니다.

```bash
npm install -g @oliverne/myboxctl
myboxctl --version
```

MYBOX PAT는 `MYBOX_PAT` 환경 변수로 설정하거나 `~/.config/myboxctl/credentials`에 한 줄로
저장(`chmod 600`)하세요. PAT를 명령 인자·소스·로그·Git에 넣으면 안 됩니다.

## 빠른 시작

원격 경로는 `/`로 시작하는 POSIX 절대 경로입니다. 공백이 있는 경로는 셸에서 따옴표로 감싸세요.

```bash
myboxctl status
myboxctl list /agents
myboxctl info /agents/report.md
myboxctl mkdir -p /agents/output
myboxctl upload ./report.md /agents/output/ --mkdir
printf 'hello\n' | myboxctl upload - /agents/output/hello.txt --mkdir
tar -czf - ./reports | myboxctl upload - /agents/backups/reports.tar.gz --mkdir
myboxctl download /agents/output/report.md ./report.md
myboxctl upload ./reports /agents/ --recursive --mkdir
myboxctl download /agents/reports ./reports-copy --recursive
myboxctl rename /agents/output/draft.md final.md
myboxctl move /agents/output/final.md /agents/archive/
myboxctl delete /agents/output/report.md
```

## 꼭 알아둘 동작

- `upload`는 content hash가 아니라 크기와 수정 시각을 비교합니다. 같은 파일은 건너뛰고 원격 파일이
  명백히 더 최신이면 중단하며, 의도적으로 덮어쓸 때만 `--force`를 사용합니다.
- `download`는 `--overwrite`를 지정하지 않으면 기존 로컬 파일을 덮어쓰지 않습니다.
- 폴더 전송에는 `--recursive`가 필수이며 기존 tree와 병합하지 않습니다. symlink와 비이식 이름,
  macOS의 `._` AppleDouble 파일은 제외/거부됩니다. 중단된 재귀 업로드는 `--checkpoint <file>`과
  `--resume <file>`로 재개할 수 있습니다.
- `delete`는 대상을 MYBOX 휴지통으로 이동합니다. 루트·암호 폴더·공유 받은 폴더는 지원하지 않습니다.
- `rename`과 `move`는 `resourceId`를 유지하며 대상에 이름이 충돌하면 변경 전에 중단합니다.
- `upload`, `download`, `delete`, `rename`, `move`는 `--dry-run`으로 실제 변경이나 로컬 파일 생성
  없이 예상 결과와 충돌 여부를 미리 검증할 수 있습니다.
- 사람용 `list`/`info` 수정 시각은 로컬 시간대를 사용하며(`--tz`, `MYBOX_TIMEZONE`, `config.json`
  `timezone`으로 재정의 가능), `--json`은 항상 UTC ISO 8601을 반환합니다. `list`는
  `--type <file|folder>`, `--sort <name|modified|size>`, `--reverse`, `--limit <n>`을 지원합니다.

## 자동화 및 에이전트

자동화 호출에서는 `--json`으로 `schemaVersion: 1` stdout envelope를 받고 exit code(`0` 성공,
`2–5` 입력·인증·없음·충돌, `6–8` API·로컬 I/O·rate limit, `70` 내부 오류)를 먼저 확인하세요.
진행 event는 `--verbose`(stderr JSONL), 요금제 한도는 `MYBOX_PLAN`(또는
`~/.config/myboxctl/config.json`), 지원용 로그는 `--diagnostic-log <file>` 또는
`{"diagnostics":{"onError":true}}`를 사용합니다. 세부 계약은
[docs/reference/cli-contract.md](docs/reference/cli-contract.md)를 참고하세요.

AI 에이전트용 스킬은
[`.agents/skills/myboxctl`](https://github.com/oliverne/myboxctl/tree/main/.agents/skills/myboxctl)
디렉터리를 에이전트의 skill 경로(예: `~/.hermes/skills/myboxctl/`)에 복사해 사용합니다.

## 개발 및 라이선스

소스 개발에는 Bun 1.4 이상이 필요합니다.

```bash
bun install --frozen-lockfile
bun run check
MYBOX_PAT=<YOUR_PAT> bun run test:integration   # 선택적 실제 MYBOX 테스트
```

- [NAVER MYBOX Open API](https://developers.mybox.naver.com/getting-started)
- [MIT License](LICENSE)
