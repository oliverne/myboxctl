import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UploadDependencies } from "../../src/features/upload.ts";
import { resolveUploadDestination } from "../../src/features/upload-command.ts";
import { createFakeHttpServer, type FakeHttpServer, type RecordedRequest } from "../http/server.ts";

const servers: FakeHttpServer[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function searchPage(resources: unknown[] = []) {
  return { resources, responseMetaData: {} };
}

function storageResponse(maxFileBytes = 1_000_000) {
  return {
    fileCounts: {
      archive: 0,
      audio: 0,
      document: 0,
      etc: 0,
      executable: 0,
      image: 0,
      total: 0,
      video: 0,
    },
    maxFileBytes,
    quotaBytes: 10_000_000,
    trashAutoDeleteDays: 30,
    usedBytes: 0,
  };
}

async function runCli(
  args: string[],
  baseUrl: string,
  options: {
    stdin?: Uint8Array | string | "pipe";
    env?: Record<string, string>;
  } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const subprocess = Bun.spawn(["bun", "run", "src/cli.ts", ...args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MYBOX_PAT: "test-pat",
      MYBOX_BASE_URL: baseUrl,
      MYBOX_TIMEOUT_MS: "5000",
      MYBOX_RATE_LIMIT_STATE_PATH: join(
        tmpdir(),
        `myboxctl-cli-rate-limit-${crypto.randomUUID()}.json`,
      ),
      ...options.env,
    },
    stdin:
      options.stdin === undefined
        ? "ignore"
        : typeof options.stdin === "string" && options.stdin !== "pipe"
          ? new TextEncoder().encode(options.stdin)
          : options.stdin,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
    subprocess.exited,
  ]);
  return { exitCode, stdout, stderr };
}

describe("upload local basename", () => {
  function stubDependencies(): UploadDependencies {
    return {
      client: {} as never,
      resolver: { resolveCanonical: async () => ({}) } as never,
      uploader: {} as never,
      timeoutMs: 1_000,
    };
  }

  test("uses host-native basename without normalizing backslashes on POSIX", async () => {
    if (process.platform === "win32") return;
    const destination = await resolveUploadDestination(
      "/tmp/data/report\\2026.txt",
      undefined,
      {},
      stubDependencies(),
    );
    expect(destination).toBe("/report\\2026.txt");
  });

  test("keeps a Windows-style path literal on POSIX", async () => {
    if (process.platform === "win32") return;
    const destination = await resolveUploadDestination(
      "C:\\Users\\tester\\data\\file name.txt",
      undefined,
      {},
      stubDependencies(),
    );
    expect(destination).toBe("/C:\\Users\\tester\\data\\file name.txt");
  });
});

describe("upload command subprocess contract", () => {
  test("uploads a local file and emits one JSON envelope", async () => {
    const directory = await mkdtemp(join(tmpdir(), "myboxctl-upload-cli-"));
    directories.push(directory);
    const localPath = join(directory, "한글 report.txt");
    await writeFile(localPath, "content");
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse() };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        if (request.path === "/v1/drive/files") {
          return {
            status: 201,
            body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
          };
        }
        if (request.path === "/storage/upload") {
          return { body: { resourceId: "file-1", name: "report.txt", fileSize: 7 } };
        }
        if (request.path === "/v1/drive/resources/file-1") {
          return {
            body: {
              resourceId: "file-1",
              parentId: "parent-1",
              name: "report.txt",
              type: "file",
              size: 7,
              createdAt: "2026-08-23T10:00:00Z",
              modifiedAt: "2026-08-23T10:00:01Z",
              accessedAt: "2026-08-23T10:00:01Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected request" } };
      },
    });
    servers.push(server);

    const result = await runCli(["upload", localPath, "/report.txt", "--json"], server.baseUrl);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      ok: true,
      command: "upload",
      action: "uploaded",
      data: {
        path: "/report.txt",
        resourceId: "file-1",
        sizeBytes: 7,
        modifiedAt: "2026-08-23T10:00:01.000Z",
        reason: "remote-absent",
      },
    });
    expect(result.stderr).toBe("");
    expect(
      server.requests.find((request) => request.path === "/storage/upload")?.bodyText,
    ).toContain("content\r\n--");

    const verbose = await runCli(
      ["upload", localPath, "/report.txt", "--json", "--verbose"],
      server.baseUrl,
    );
    expect(verbose.exitCode).toBe(0);
    expect(JSON.parse(verbose.stdout)).toMatchObject({ ok: true, command: "upload" });
    const events = verbose.stderr
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; command: string });
    expect(events.every((event) => event.command === "upload")).toBe(true);
    expect(events.map((event) => event.event)).toContain("upload.transfer-started");
    expect(events.map((event) => event.event)).toContain("upload.transfer-completed");
  });

  test("rejects a control-character remote path before HTTP", async () => {
    const directory = await mkdtemp(join(tmpdir(), "myboxctl-upload-cli-control-"));
    directories.push(directory);
    const localPath = join(directory, "local.txt");
    await writeFile(localPath, "content");
    const server = await createFakeHttpServer();
    servers.push(server);

    const remotePath = `/report${String.fromCodePoint(0x0d)}injected.txt`;
    const result = await runCli(["upload", localPath, remotePath, "--json"], server.baseUrl);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      command: "upload",
      error: { kind: "invalid-remote-path", retryable: false },
    });
    expect(server.requests).toHaveLength(0);
  });

  test("returns FILE_TOO_LARGE before upload mutation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "myboxctl-upload-cli-large-"));
    directories.push(directory);
    const localPath = join(directory, "large.txt");
    await writeFile(localPath, "content");
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(1) };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected request" } };
      },
    });
    servers.push(server);

    const result = await runCli(["upload", localPath, "/large.txt", "--json"], server.baseUrl);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      command: "upload",
      error: { kind: "invalid-arguments", code: "FILE_TOO_LARGE", retryable: false },
    });
    expect(server.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });
});

describe("stdin upload subprocess contract", () => {
  test("uploads piped stdin (non-empty and 0-byte) and leaves no temp spool files", async () => {
    const tempDir = await makeTempDir();
    let expectedSize = 6;
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(100) };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/notes") {
            return {
              body: searchPage([
                { resourceId: "folder-notes", name: "notes", type: "folder", path: "/notes" },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        if (request.method === "POST" && request.path === "/v1/drive/folders") {
          return {
            status: 201,
            body: { resourceId: "folder-notes", name: "notes", parentId: "root" },
          };
        }
        if (request.method === "POST" && request.path === "/v1/drive/files") {
          return {
            status: 201,
            body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
          };
        }
        if (request.method === "POST" && request.path === "/storage/upload") {
          return { body: { resourceId: "file-stdin", name: "hello.txt", fileSize: expectedSize } };
        }
        if (request.path === "/v1/drive/resources/file-stdin") {
          return {
            body: {
              resourceId: "file-stdin",
              parentId: "root",
              name: "hello.txt",
              type: "file",
              size: expectedSize,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected request" } };
      },
    });
    servers.push(server);

    const nonEmpty = await runCli(
      ["upload", "-", "/notes/hello.txt", "--mkdir", "--json"],
      server.baseUrl,
      {
        stdin: "hello\n",
        env: { TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir },
      },
    );
    expect(nonEmpty.exitCode).toBe(0);
    expect(nonEmpty.stderr).toBe("");
    expect(JSON.parse(nonEmpty.stdout)).toMatchObject({
      schemaVersion: 1,
      ok: true,
      command: "upload",
      action: "uploaded",
      data: { path: "/notes/hello.txt", resourceId: "file-stdin", sizeBytes: 6 },
    });
    expect(server.requests.find((r) => r.path === "/storage/upload")?.bodyText).toContain(
      "hello\n\r\n--",
    );
    expect(await readdir(tempDir)).toEqual([]);

    expectedSize = 0;
    const empty = await runCli(["upload", "-", "/notes/hello.txt", "--json"], server.baseUrl, {
      stdin: new Uint8Array(0),
      env: { TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir },
    });
    expect(empty.exitCode).toBe(0);
    expect(empty.stderr).toBe("");
    expect(JSON.parse(empty.stdout)).toMatchObject({
      ok: true,
      command: "upload",
      action: "uploaded",
      data: { path: "/notes/hello.txt", sizeBytes: 0 },
    });
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("rejects over-limit stdin, cleans temp files, and redacts diagnostic log", async () => {
    const tempDir = await makeTempDir();
    const logDir = await makeTempDir();
    const logPath = join(logDir, "stdin-diag.jsonl");
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(4) };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected request" } };
      },
    });
    servers.push(server);

    const result = await runCli(
      ["upload", "-", "/too-big.txt", "--json", "--diagnostic-log", logPath],
      server.baseUrl,
      {
        stdin: "too-long",
        env: { TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir, MYBOX_PAT: "mbx_pat_secret_123" },
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      command: "upload",
      error: { kind: "invalid-arguments", code: "FILE_TOO_LARGE" },
    });
    expect(server.requests.filter((r) => r.method === "POST")).toHaveLength(0);
    expect(await readdir(tempDir)).toEqual([]);
    const logText = await readFile(logPath, "utf8");
    expect(logText).not.toContain("mbx_pat_secret_123");
  });

  const testPosixSignal = process.platform === "win32" ? test.skip : test;
  testPosixSignal("aborts blocked stdin pipe on SIGINT and removes temp spool file", async () => {
    const tempDir = await makeTempDir();
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(100) };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/notes") {
            return {
              body: searchPage([
                { resourceId: "folder-notes", name: "notes", type: "folder", path: "/notes" },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        if (request.method === "POST" && request.path === "/v1/drive/folders") {
          return {
            status: 201,
            body: { resourceId: "folder-notes", name: "notes", parentId: "root" },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected request" } };
      },
    });
    servers.push(server);

    const subprocess = Bun.spawn(
      ["bun", "run", "src/cli.ts", "upload", "-", "/blocked.txt", "--json"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          MYBOX_PAT: "test-pat",
          MYBOX_BASE_URL: server.baseUrl,
          MYBOX_TIMEOUT_MS: "10000",
          TMPDIR: tempDir,
          TEMP: tempDir,
          TMP: tempDir,
          MYBOX_RATE_LIMIT_STATE_PATH: join(
            tmpdir(),
            `myboxctl-cli-rate-limit-${crypto.randomUUID()}.json`,
          ),
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    for (let attempt = 0; attempt < 200; attempt += 1) {
      const files = await readdir(tempDir);
      if (files.some((name) => name.startsWith(".myboxctl-stdin-"))) break;
      await Bun.sleep(10);
    }

    subprocess.kill("SIGINT");
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);

    expect(exitCode).toBe(7);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({
      ok: false,
      command: "upload",
      error: { kind: "local-file", code: "STDIN_INTERRUPTED" },
    });
    expect(await readdir(tempDir)).toEqual([]);
  });
});

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "myboxctl-upload-cli-stdin-"));
  directories.push(directory);
  return directory;
}
