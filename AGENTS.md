# Project Instructions

## Communication

- Respond in Korean. Assume the user is an experienced full-stack web developer.
- Keep changes small and pragmatic. Do not add features outside the active phase.

## Runtime and tooling

- Use Bun 1.4.0 or later. `package.json` declares `engines.bun` as the minimum supported version.
- Use `bun install`, `bun run`, `bun test`, and `bun build`; do not introduce npm, pnpm,
  Yarn, tsx, Vitest, or a second runtime without explicit approval.
- Use TypeScript, ESM, Biome, and Bun's built-in test runner.
- HTTP calls use Bun's standards-compatible `fetch` unless a verified MYBOX behavior requires
  otherwise.

## Architecture

- Implement a vertical slice by command. Keep command orchestration in `src/features/`, shared
  MYBOX transport, Zod contracts, and shared rate limiters in `src/mybox/`, remote path/Unicode
  resolution in `src/remote/`, and local file safety helpers in `src/local/`.
- Do not call `fetch` directly from a CLI command.
- Derive TypeScript response types from Zod schemas where practical; do not maintain duplicate
  handwritten API types and schemas.
- Add an interface only at a real substitution boundary. TypeScript structural typing is enough
  for most tests.
- Keep `put` policy as a pure function independent of I/O.

## Workflow

1. Read `docs/PLAN.md`, `docs/PROGRESS.md`, `docs/HANDOFF.md`, and the active phase document.
2. Work only on the phase marked `in_progress` unless the user explicitly changes scope.
3. For behavior changes, write a failing test first when practical.
4. Run the verification commands required by the active phase.
5. Before stopping, update `docs/PROGRESS.md` and `docs/HANDOFF.md` with facts only.
6. If a change alters the public CLI contract, update `docs/reference/cli-contract.md` and
   `.agents/skills/myboxctl/` together.
7. Treat `git commit`, `git push`, `git tag`, `npm publish`, and live MYBOX mutations as separate
   explicit approval boundaries.

Do not mark a task or phase complete when its required verification was skipped or failed.
Record unverified work explicitly.

## MYBOX safety

- Never commit, print, or log PATs, Authorization headers, upload URLs, download URLs, or tokens.
- Do not accept the PAT as a CLI argument.
- Treat official documentation and reproducible integration-test observations as API facts.
  Record mismatches in `docs/reference/mybox-api.md`.
- Integration tests may mutate only their unique child path under
  `/myboxctl-integration-test/`. Never delete or overwrite outside that prefix.
- Do not retry mutating requests through a generic retry wrapper. Follow the operation-specific
  policy in `docs/architecture/reliability.md`.

## Required checks

Run the checks relevant to the change. The normal full check (`typecheck`, `lint`, `build`, `test`)
is:

```bash
bun run check
```

Format code and Markdown, and check for whitespace issues before finishing:

```bash
bun run format
git diff --check
```

Integration tests are opt-in and require explicit credentials:

```bash
bun run test:integration
```

---

## Bun 1.4 details

Read [`docs/reference/bun-1.4.md`](docs/reference/bun-1.4.md) only when the task involves Bun-specific
APIs, dependency choices, runtime compatibility, or Bun CLI/tooling. The runtime and command rules above
always apply.
