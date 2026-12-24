# myboxctl

[한국어](https://github.com/oliverne/myboxctl/blob/main/README.ko.md)

`myboxctl` is a small, predictable CLI for managing files through the NAVER MYBOX Open API.
It is designed for both terminal use and AI-agent subprocesses, and is not a sync tool, SDK, MCP
server, or full API wrapper. Independent project, not affiliated with NAVER.

## Commands

| Command       | Purpose                                              |
| ------------- | ---------------------------------------------------- |
| `list` / `ls` | List a folder or show one resource                   |
| `info`        | Show file or folder metadata                         |
| `status`      | Check authentication, plan limits, and storage quota |
| `mkdir`       | Create a remote folder (`-p` / `--parents`)          |
| `upload`      | Upload a file or an explicit recursive folder tree   |
| `download`    | Download a file or an explicit recursive folder tree |
| `delete`      | Move a remote file or folder to the MYBOX trash      |
| `rename`      | Rename a file or folder in place                     |
| `move`        | Move a file or folder into an existing folder        |

## Install

Requires Node.js 20 or later.

```bash
npm install -g @oliverne/myboxctl
myboxctl --version
```

Configure your MYBOX PAT via `MYBOX_PAT` or as a single line in `~/.config/myboxctl/credentials`
(`chmod 600`). Never pass a PAT as a CLI argument or store it in code, logs, or Git.

## Quick start

Remote paths are absolute POSIX paths starting with `/`. Quote paths that contain spaces.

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

## Key behavior

- `upload` compares size and modification time (not content hashes): it skips matching files and
  stops if the remote file is clearly newer. Pass `--force` only for intentional overwrites.
- `download` preserves existing local files unless `--overwrite` is specified.
- Folder transfers require `--recursive`, never merge into an existing destination tree, reject
  symlinks and non-portable names, and skip macOS `._` AppleDouble metadata files. Interrupted
  recursive uploads can be resumed with `--checkpoint <file>` and `--resume <file>`.
- `delete` moves resources to the MYBOX trash. Root, encrypted folders, and shared-with-me folders
  are not supported.
- `rename` and `move` keep the resource ID and abort before mutating on name collisions.
- `upload`, `download`, `delete`, `rename`, and `move` support `--dry-run` to preview the planned
  action and check conflicts without mutating remote state or creating local files.
- Human `list`/`info` timestamps use local time (override with `--tz`, `MYBOX_TIMEZONE`, or
  `config.json` `timezone`); `--json` always returns UTC ISO 8601. `list` also supports
  `--type <file|folder>`, `--sort <name|modified|size>`, `--reverse`, and `--limit <n>`.

## Automation & Agent Skill

Add `--json` for a single `schemaVersion: 1` stdout envelope and check the exit code (`0` success,
`2–5` input/auth/missing/conflict, `6–8` API/local I/O/rate limit, `70` internal error). Use
`--verbose` for stderr JSONL progress, `MYBOX_PLAN` (or `~/.config/myboxctl/config.json`) for
plan limits, and `--diagnostic-log <file>` or `{"diagnostics":{"onError":true}}` for redacted
support logs. See [docs/reference/cli-contract.md](docs/reference/cli-contract.md) for details.

For AI agents, copy
[`.agents/skills/myboxctl`](https://github.com/oliverne/myboxctl/tree/main/.agents/skills/myboxctl)
into your agent's skill directory (e.g. `~/.hermes/skills/myboxctl/`).

## Development & License

Source development requires Bun 1.4 or later:

```bash
bun install --frozen-lockfile
bun run check
MYBOX_PAT=<YOUR_PAT> bun run test:integration   # optional live MYBOX tests
```

- [NAVER MYBOX Open API](https://developers.mybox.naver.com/getting-started)
- [MIT License](LICENSE)
