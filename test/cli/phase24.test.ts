import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFakeHttpServer, type FakeHttpServer } from "../http/server.ts";

const temporaryDirectories: string[] = [];
const servers: FakeHttpServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix = "myboxctl-phase24-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

function resource(input: {
  resourceId: string;
  name: string;
  type: "file" | "folder";
  path?: string;
  parentPath?: string;
  parentId?: string;
  size?: number;
  modifiedAt?: string;
}) {
  return {
    parentId: input.parentId ?? "parent-1",
    size: input.size ?? 0,
    createdAt: "2026-08-22T10:00:00Z",
    modifiedAt: input.modifiedAt ?? "2026-08-22T10:00:00Z",
    accessedAt: "2026-08-22T10:00:00Z",
    isFavorite: false,
    isHidden: false,
    lastModifiedBy: "tester",
    ...input,
  };
}

function page(resources: Array<Parameters<typeof resource>[0]>) {
  return {
    resources: resources.map(resource),
    responseMetaData: {},
    fileCount: resources.filter((item) => item.type === "file").length,
    subFolderCount: resources.filter((item) => item.type === "folder").length,
  };
}

async function runCli(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const homeDir = await makeTempDir("myboxctl-home-");
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && entry[0] !== "MYBOX_PAT" && entry[0] !== "MYBOX_JSON",
      ),
    ),
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
    MYBOX_PAT: "test-pat",
    MYBOX_TIMEOUT_MS: "5000",
    MYBOX_RATE_LIMIT_STATE_PATH: join(homeDir, "rate-limit.json"),
  };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  const subprocess = Bun.spawn(["bun", "run", "src/cli.ts", ...args], {
    cwd: process.cwd(),
    env,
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

describe("Phase 24 domain error codes", () => {
  test("returns PAT_MISSING and CONFIG_INVALID for configuration failures", async () => {
    const missingPat = await runCli(["list", "/", "--json"], { MYBOX_PAT: undefined });
    expect(missingPat.exitCode).toBe(2);
    expect(JSON.parse(missingPat.stdout)).toMatchObject({
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments", code: "PAT_MISSING" },
    });

    const invalidTimeout = await runCli(["list", "/", "--json"], { MYBOX_TIMEOUT_MS: "0" });
    expect(invalidTimeout.exitCode).toBe(2);
    expect(JSON.parse(invalidTimeout.stdout)).toMatchObject({
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments", code: "CONFIG_INVALID" },
    });

    const invalidTz = await runCli(["list", "/", "--tz", "Mars/Olympus", "--json"]);
    expect(invalidTz.exitCode).toBe(2);
    expect(JSON.parse(invalidTz.stdout)).toMatchObject({
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments", code: "CONFIG_INVALID" },
    });
  });

  test("returns ROOT_OPERATION_FORBIDDEN for root delete, rename, move, and download", async () => {
    const del = await runCli(["delete", "/", "--json"]);
    expect(del.exitCode).toBe(2);
    expect(JSON.parse(del.stdout).error.code).toBe("ROOT_OPERATION_FORBIDDEN");

    const ren = await runCli(["rename", "/", "new-name", "--json"]);
    expect(ren.exitCode).toBe(2);
    expect(JSON.parse(ren.stdout).error.code).toBe("ROOT_OPERATION_FORBIDDEN");

    const mov = await runCli(["move", "/", "/dest", "--json"]);
    expect(mov.exitCode).toBe(2);
    expect(JSON.parse(mov.stdout).error.code).toBe("ROOT_OPERATION_FORBIDDEN");

    const dl = await runCli(["download", "/", "--json"]);
    expect(dl.exitCode).toBe(2);
    expect(JSON.parse(dl.stdout).error.code).toBe("ROOT_OPERATION_FORBIDDEN");
  });

  test("returns RECURSIVE_REQUIRED, DESTINATION_DIR_MISSING, DESTINATION_NOT_DIRECTORY, TARGET_IS_DIRECTORY, TARGET_IS_FILE, and LOCAL_FILE_EXISTS", async () => {
    const server = await createFakeHttpServer({
      handler: (req) => {
        if (req.path === "/v1/search/resources/folders") {
          const path = req.query.get("path");
          if (path === "/folder") {
            return {
              body: page([
                { resourceId: "folder-1", name: "folder", type: "folder", path: "/folder" },
              ]),
            };
          }
          return { body: page([]) };
        }
        if (req.path === "/v1/search/resources/files") {
          const path = req.query.get("path");
          if (path === "/existing.txt" || req.query.get("q") === "existing.txt") {
            return {
              body: page([
                {
                  resourceId: "file-1",
                  name: "existing.txt",
                  type: "file",
                  path: "/existing.txt",
                  parentPath: "/",
                  size: 5,
                },
              ]),
            };
          }
          return { body: page([]) };
        }
        if (req.path === "/v1/drive/resources/file-1") {
          return {
            body: resource({
              resourceId: "file-1",
              name: "existing.txt",
              type: "file",
              path: "/existing.txt",
              parentPath: "/",
              size: 5,
            }),
          };
        }
        if (req.path === "/v1/drive/resources/folder-1") {
          return {
            body: resource({ resourceId: "folder-1", name: "folder", type: "folder" }),
          };
        }
        return { status: 404, body: { code: "NOT_FOUND" } };
      },
    });
    servers.push(server);

    const workDir = await makeTempDir("myboxctl-work-");
    const localSubDir = join(workDir, "dir");
    await mkdir(localSubDir, { recursive: true });
    const localFile = join(workDir, "sample.txt");
    await writeFile(localFile, "hello");

    const recursiveUpload = await runCli(["upload", localSubDir, "/", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(recursiveUpload.exitCode).toBe(2);
    expect(JSON.parse(recursiveUpload.stdout).error.code).toBe("RECURSIVE_REQUIRED");

    const recursiveDownload = await runCli(["download", "/folder", workDir, "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(recursiveDownload.exitCode).toBe(5);
    expect(JSON.parse(recursiveDownload.stdout).error.code).toBe("RECURSIVE_REQUIRED");

    const missingRemoteDir = await runCli(["upload", localFile, "/missing-dir/", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(missingRemoteDir.exitCode).toBe(4);
    expect(JSON.parse(missingRemoteDir.stdout).error.code).toBe("DESTINATION_DIR_MISSING");

    const notDirRemote = await runCli(["upload", localFile, "/existing.txt/", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(notDirRemote.exitCode).toBe(5);
    expect(JSON.parse(notDirRemote.stdout).error.code).toBe("DESTINATION_NOT_DIRECTORY");

    const targetIsDir = await runCli(["mkdir", "/folder", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(targetIsDir.exitCode).toBe(5);
    expect(JSON.parse(targetIsDir.stdout).error.code).toBe("TARGET_IS_DIRECTORY");

    const targetIsFile = await runCli(["mkdir", "/existing.txt", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(targetIsFile.exitCode).toBe(5);
    expect(JSON.parse(targetIsFile.stdout).error.code).toBe("TARGET_IS_FILE");

    const localExists = await runCli(["download", "/existing.txt", localFile, "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(localExists.exitCode).toBe(5);
    expect(JSON.parse(localExists.stdout).error.code).toBe("LOCAL_FILE_EXISTS");

    const missingLocalParent = await runCli(
      ["download", "/existing.txt", join(workDir, "no-such-dir", "out.txt"), "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(missingLocalParent.exitCode).toBe(7);
    expect(JSON.parse(missingLocalParent.stdout).error.code).toBe("DESTINATION_DIR_MISSING");

    const notDirLocalParent = await runCli(
      ["download", "/existing.txt", join(localFile, "sub", "out.txt"), "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(notDirLocalParent.exitCode).toBe(7);
    expect(JSON.parse(notDirLocalParent.stdout).error.code).toBe("DESTINATION_NOT_DIRECTORY");

    const ancestorIsFile = await runCli(["mkdir", "-p", "/existing.txt/sub", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(ancestorIsFile.exitCode).toBe(5);
    expect(JSON.parse(ancestorIsFile.stdout).error.code).toBe("DESTINATION_NOT_DIRECTORY");
  });
});

describe("Phase 24 MYBOX_JSON environment variable", () => {
  test("enables JSON output on success, failure, bootstrap error, and automatic diagnostics", async () => {
    const server = await createFakeHttpServer({
      handler: (req) => {
        if (req.path === "/v1/search/resources/folders" && req.query.get("path") === "/") {
          return {
            body: page([{ resourceId: "folder-1", name: "docs", type: "folder" }]),
          };
        }
        return { body: page([]) };
      },
    });
    servers.push(server);

    const okRun = await runCli(["list", "/"], {
      MYBOX_BASE_URL: server.baseUrl,
      MYBOX_JSON: "1",
    });
    expect(okRun.exitCode).toBe(0);
    expect(okRun.stderr).toBe("");
    expect(JSON.parse(okRun.stdout)).toMatchObject({
      schemaVersion: 1,
      ok: true,
      command: "list",
      action: "listed",
    });

    const failRun = await runCli(["list", "/"], {
      MYBOX_PAT: undefined,
      MYBOX_JSON: "true",
    });
    expect(failRun.exitCode).toBe(2);
    expect(failRun.stderr).toBe("");
    expect(JSON.parse(failRun.stdout)).toMatchObject({
      schemaVersion: 1,
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments", code: "PAT_MISSING" },
    });

    const bootstrapFail = await runCli(["list", "--diagnostic-log"], {
      MYBOX_JSON: "1",
    });
    expect(bootstrapFail.exitCode).toBe(2);
    expect(bootstrapFail.stderr).toBe("");
    expect(JSON.parse(bootstrapFail.stdout)).toMatchObject({
      schemaVersion: 1,
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments" },
    });

    const diagHome = await makeTempDir("myboxctl-diag-");
    await mkdir(join(diagHome, ".config", "myboxctl"), { recursive: true });
    await writeFile(
      join(diagHome, ".config", "myboxctl", "config.json"),
      JSON.stringify({ diagnostics: { onError: true } }),
    );
    const diagRun = await runCli(["delete", "/"], {
      HOME: diagHome,
      XDG_CONFIG_HOME: join(diagHome, ".config"),
      XDG_STATE_HOME: join(diagHome, ".local", "state"),
      MYBOX_JSON: "1",
    });
    expect(diagRun.exitCode).toBe(2);
    const diagEnvelope = JSON.parse(diagRun.stdout);
    expect(diagEnvelope.diagnosticLogPath).toBeString();
    const diagDir = join(diagHome, ".local", "state", "myboxctl", "diagnostics");
    const files = await readdir(diagDir);
    expect(files).toHaveLength(1);
    const firstFile = files[0];
    if (firstFile === undefined) throw new Error("Expected diagnostic file");
    const firstLine = (await readFile(join(diagDir, firstFile), "utf8")).split("\n")[0];
    if (firstLine === undefined) throw new Error("Expected diagnostic record");
    const firstRecord = JSON.parse(firstLine);
    expect(firstRecord.data.options.json).toBe(true);
  });

  test("respects --json precedence, --help/--version exemptions, and invalid MYBOX_JSON", async () => {
    const server = await createFakeHttpServer({
      handler: () => ({ body: page([]) }),
    });
    servers.push(server);

    const cliOverridesEnv = await runCli(["list", "/", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
      MYBOX_JSON: "0",
    });
    expect(cliOverridesEnv.exitCode).toBe(0);
    expect(JSON.parse(cliOverridesEnv.stdout)).toMatchObject({ ok: true, command: "list" });

    const helpRun = await runCli(["--help"], { MYBOX_JSON: "1" });
    expect(helpRun.exitCode).toBe(0);
    expect(helpRun.stdout).toContain("Usage: myboxctl");

    const versionRun = await runCli(["--version"], { MYBOX_JSON: "1" });
    expect(versionRun.exitCode).toBe(0);
    expect(versionRun.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

    const invalidHuman = await runCli(["list", "/"], { MYBOX_JSON: "yes" });
    expect(invalidHuman.exitCode).toBe(2);
    expect(invalidHuman.stdout).toBe("");
    expect(invalidHuman.stderr).toContain("Code: CONFIG_INVALID");

    const invalidJson = await runCli(["list", "/", "--json"], { MYBOX_JSON: "yes" });
    expect(invalidJson.exitCode).toBe(2);
    expect(invalidJson.stderr).toBe("");
    expect(JSON.parse(invalidJson.stdout)).toMatchObject({
      ok: false,
      command: "list",
      error: { kind: "invalid-arguments", code: "CONFIG_INVALID" },
    });

    const unknownRootOption = await runCli(["--bogus"], { MYBOX_JSON: "1" });
    expect(unknownRootOption.exitCode).toBe(2);
    expect(unknownRootOption.stderr).toBe("");
    expect(JSON.parse(unknownRootOption.stdout)).toMatchObject({
      schemaVersion: 1,
      ok: false,
      command: "myboxctl",
      error: { kind: "invalid-arguments" },
    });
  });
});
