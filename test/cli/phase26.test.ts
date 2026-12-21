import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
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

async function makeTempDir(prefix = "myboxctl-phase26-"): Promise<string> {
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
    parentId: input.parentId ?? "root-id",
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

function storagePayload(
  overrides: { quotaBytes?: number; usedBytes?: number; maxFileBytes?: number } = {},
) {
  return {
    fileCounts: {
      archive: 0,
      audio: 0,
      document: 1,
      etc: 0,
      executable: 0,
      image: 0,
      total: 1,
      video: 0,
    },
    maxFileBytes: overrides.maxFileBytes ?? 5_000_000_000,
    quotaBytes: overrides.quotaBytes ?? 30_000_000_000,
    trashAutoDeleteDays: 30,
    usedBytes: overrides.usedBytes ?? 1_000_000_000,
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
    MYBOX_PAT: "mbx_pat_phase26_secret",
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

describe("Phase 26 status command", () => {
  test("reports auth, plan rate limits, and storage quota in JSON and human mode without leaking PAT", async () => {
    const server = await createFakeHttpServer({
      handler: (request) => {
        if (request.method === "GET" && request.path === "/v1/drive/storage") {
          return {
            status: 200,
            body: storagePayload({
              quotaBytes: 2_000_000_000_000,
              usedBytes: 500_000_000_000,
              maxFileBytes: 10_000_000_000,
            }),
          };
        }
        return { status: 404, body: { code: "NOT_FOUND", message: "Unexpected" } };
      },
    });
    servers.push(server);

    const jsonResult = await runCli(["status", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
      MYBOX_PLAN: "2TB",
    });
    expect(jsonResult.exitCode).toBe(0);
    expect(jsonResult.stderr).toBe("");
    expect(JSON.parse(jsonResult.stdout)).toEqual({
      schemaVersion: 1,
      ok: true,
      command: "status",
      action: "checked",
      data: {
        authenticated: true,
        plan: "2TB",
        isDefaultPlan: false,
        rateLimits: {
          searchRequestsPerMinute: 30,
          deleteRequestsPerMinute: 240,
          otherRequestsPerMinute: 60,
          downloadUrlsPerDay: 2000,
        },
        storage: {
          quotaBytes: 2_000_000_000_000,
          usedBytes: 500_000_000_000,
          availableBytes: 1_500_000_000_000,
          maxFileBytes: 10_000_000_000,
        },
        diagnosticsOnError: false,
      },
    });
    expect(jsonResult.stdout).not.toContain("mbx_pat_phase26_secret");

    const humanResult = await runCli(["status"], { MYBOX_BASE_URL: server.baseUrl });
    expect(humanResult.exitCode).toBe(0);
    expect(humanResult.stdout).toContain("Authenticated: yes");
    expect(humanResult.stdout).toContain("Plan:          default (unconfigured)");
    expect(humanResult.stdout).toContain("Rate limits:   search 10/min, delete 60/min");
    expect(humanResult.stdout).not.toContain("mbx_pat_phase26_secret");
  });

  test("returns exit 2 for missing PAT and exit 3 for 401/403 authentication errors", async () => {
    const missingPat = await runCli(["status", "--json"], { MYBOX_PAT: undefined });
    expect(missingPat.exitCode).toBe(2);
    expect(JSON.parse(missingPat.stdout)).toMatchObject({
      ok: false,
      command: "status",
      error: { kind: "invalid-arguments", code: "PAT_MISSING" },
    });

    const server = await createFakeHttpServer({
      handler: () => ({ status: 401, body: { code: "UNAUTHORIZED", message: "Invalid token" } }),
    });
    servers.push(server);

    const unauthorized = await runCli(["status", "--json"], { MYBOX_BASE_URL: server.baseUrl });
    expect(unauthorized.exitCode).toBe(3);
    expect(JSON.parse(unauthorized.stdout)).toMatchObject({
      ok: false,
      command: "status",
      error: { kind: "authentication" },
    });
  });
});

describe("Phase 26 --dry-run", () => {
  test("upload --dry-run previews uploaded, skipped, overwritten, conflict, and FILE_TOO_LARGE with zero mutations", async () => {
    const workDir = await makeTempDir("myboxctl-p26-upload-");
    const newFile = join(workDir, "new.txt");
    const sameFile = join(workDir, "same.txt");
    const olderLocal = join(workDir, "older.txt");
    await writeFile(newFile, "hello");
    await writeFile(sameFile, "same");
    await writeFile(olderLocal, "old");
    const remoteTime = new Date("2026-08-22T10:00:00Z");
    await utimes(sameFile, remoteTime, remoteTime);
    const oldTime = new Date("2026-08-21T10:00:00Z");
    await utimes(olderLocal, oldTime, oldTime);

    const server = await createFakeHttpServer({
      handler: (request) => {
        if (request.method === "GET" && request.path === "/v1/drive/storage") {
          return { status: 200, body: storagePayload({ maxFileBytes: 10 }) };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/docs") {
            return {
              status: 200,
              body: page([
                resource({ resourceId: "dir-docs", name: "docs", type: "folder", path: "/docs" }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/files") {
          const q = request.query.get("q");
          if (q === "file-as-dir") {
            return {
              status: 200,
              body: page([
                resource({
                  resourceId: "file-not-dir",
                  name: "file-as-dir",
                  type: "file",
                  path: "/file-as-dir",
                  parentPath: "/",
                }),
              ]),
            };
          }
          if (q === "same.txt") {
            return {
              status: 200,
              body: page([
                resource({
                  resourceId: "file-same",
                  name: "same.txt",
                  type: "file",
                  path: "/same.txt",
                  parentPath: "/",
                  size: 4,
                  modifiedAt: "2026-08-22T10:00:00Z",
                }),
              ]),
            };
          }
          if (q === "older.txt") {
            return {
              status: 200,
              body: page([
                resource({
                  resourceId: "file-older",
                  name: "older.txt",
                  type: "file",
                  path: "/older.txt",
                  parentPath: "/",
                  size: 3,
                  modifiedAt: "2026-08-22T10:00:00Z",
                }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources") {
          return {
            status: 200,
            body: page([
              resource({ resourceId: "dir-docs", name: "docs", type: "folder" }),
              resource({ resourceId: "file-not-dir", name: "file-as-dir", type: "file" }),
              resource({
                resourceId: "file-same",
                name: "same.txt",
                type: "file",
                size: 4,
                modifiedAt: "2026-08-22T10:00:00Z",
              }),
              resource({
                resourceId: "file-older",
                name: "older.txt",
                type: "file",
                size: 3,
                modifiedAt: "2026-08-22T10:00:00Z",
              }),
            ]),
          };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources/file-same") {
          return {
            status: 200,
            body: resource({
              resourceId: "file-same",
              name: "same.txt",
              type: "file",
              size: 4,
              modifiedAt: "2026-08-22T10:00:00Z",
            }),
          };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources/file-older") {
          return {
            status: 200,
            body: resource({
              resourceId: "file-older",
              name: "older.txt",
              type: "file",
              size: 3,
              modifiedAt: "2026-08-22T10:00:00Z",
            }),
          };
        }
        if (request.method === "GET" && request.path.startsWith("/v1/drive/folders/")) {
          return { status: 200, body: page([]) };
        }
        return { status: 500, body: { code: "MUTATION_FORBIDDEN", message: "Unexpected call" } };
      },
    });
    servers.push(server);

    const plannedNew = await runCli(
      ["upload", newFile, "/missing-parent/sub/", "--mkdir", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(plannedNew.exitCode).toBe(0);
    expect(JSON.parse(plannedNew.stdout)).toMatchObject({
      ok: true,
      command: "upload",
      action: "planned",
      data: {
        path: "/missing-parent/sub/new.txt",
        resourceId: null,
        sizeBytes: 5,
        reason: "remote-absent",
        dryRun: true,
        plannedAction: "uploaded",
      },
    });

    const plannedSkip = await runCli(["upload", sameFile, "/same.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(plannedSkip.exitCode).toBe(0);
    expect(JSON.parse(plannedSkip.stdout)).toMatchObject({
      ok: true,
      command: "upload",
      action: "planned",
      data: {
        path: "/same.txt",
        resourceId: "file-same",
        reason: "remote-is-current",
        dryRun: true,
        plannedAction: "skipped",
      },
    });

    const conflictOlder = await runCli(
      ["upload", olderLocal, "/older.txt", "--dry-run", "--json"],
      {
        MYBOX_BASE_URL: server.baseUrl,
      },
    );
    expect(conflictOlder.exitCode).toBe(5);
    expect(JSON.parse(conflictOlder.stdout)).toMatchObject({
      ok: false,
      error: { kind: "conflict", code: "REMOTE_NEWER" },
    });

    const forcedOverwrite = await runCli(
      ["upload", olderLocal, "/older.txt", "--force", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(forcedOverwrite.exitCode).toBe(0);
    expect(JSON.parse(forcedOverwrite.stdout)).toMatchObject({
      ok: true,
      action: "planned",
      data: {
        path: "/older.txt",
        resourceId: "file-older",
        reason: "forced",
        dryRun: true,
        plannedAction: "overwritten",
      },
    });

    const ancestorFile = await runCli(
      ["upload", newFile, "/file-as-dir/sub/", "--mkdir", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(ancestorFile.exitCode).toBe(5);
    expect(JSON.parse(ancestorFile.stdout)).toMatchObject({
      ok: false,
      error: { kind: "conflict" },
    });

    const tooLarge = join(workDir, "large.txt");
    await writeFile(tooLarge, "0123456789abcdef");
    const limitErr = await runCli(["upload", tooLarge, "/large.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(limitErr.exitCode).toBe(2);
    expect(JSON.parse(limitErr.stdout)).toMatchObject({
      ok: false,
      error: { kind: "invalid-arguments", code: "FILE_TOO_LARGE" },
    });

    expect(server.requests.every((req) => req.method === "GET")).toBe(true);
  });

  test("upload --recursive --dry-run counts entries/AppleDouble, skips mutations, and rejects checkpoint/resume", async () => {
    const workDir = await makeTempDir("myboxctl-p26-rec-up-");
    const localRoot = join(workDir, "bundle");
    await mkdir(join(localRoot, "nested"), { recursive: true });
    await writeFile(join(localRoot, "a.txt"), "123");
    await writeFile(join(localRoot, "._a.txt"), "appledouble");
    await writeFile(join(localRoot, "nested", "b.txt"), "4567");
    const checkpointFile = join(workDir, "cp.json");

    const server = await createFakeHttpServer({
      handler: (request) => {
        if (request.method === "GET" && request.path === "/v1/drive/storage") {
          return { status: 200, body: storagePayload({ maxFileBytes: 100 }) };
        }
        if (request.method === "GET" && request.path.startsWith("/v1/search/resources/")) {
          return { status: 200, body: page([]) };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources") {
          return { status: 200, body: page([]) };
        }
        return { status: 500, body: { code: "MUTATION_FORBIDDEN", message: "Unexpected call" } };
      },
    });
    servers.push(server);

    const planned = await runCli(
      ["upload", localRoot, "/new-parent/", "--recursive", "--mkdir", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(planned.exitCode).toBe(0);
    expect(JSON.parse(planned.stdout)).toEqual({
      schemaVersion: 1,
      ok: true,
      command: "upload",
      action: "planned",
      data: {
        type: "folder",
        dryRun: true,
        plannedAction: "uploaded",
        remotePath: "/new-parent/bundle",
        localPath: localRoot,
        resourceId: null,
        filesPlanned: 2,
        foldersPlanned: 2,
        bytesPlanned: 7,
        excludedAppleDoubleFiles: 1,
      },
    });

    const badCombo = await runCli(
      [
        "upload",
        localRoot,
        "/",
        "--recursive",
        "--dry-run",
        "--checkpoint",
        checkpointFile,
        "--json",
      ],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(badCombo.exitCode).toBe(2);
    expect(JSON.parse(badCombo.stdout)).toMatchObject({
      ok: false,
      error: { kind: "invalid-arguments" },
    });
    expect(await readdir(workDir)).toEqual(["bundle"]);
    expect(server.requests.every((req) => req.method === "GET")).toBe(true);
  });

  test("download --dry-run (single & recursive) never calls createDownloadUrl or writes local files", async () => {
    const workDir = await makeTempDir("myboxctl-p26-dl-");
    const existingLocal = join(workDir, "existing.txt");
    await writeFile(existingLocal, "keep-me");
    const targetNew = join(workDir, "report.txt");
    const folderTarget = join(workDir, "dest");
    await mkdir(folderTarget, { recursive: true });

    const server = await createFakeHttpServer({
      handler: (request) => {
        if (request.path.endsWith("/download")) {
          return { status: 500, body: { code: "QUOTA_CONSUMED", message: "Forbidden in dry-run" } };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/files") {
          if (request.query.get("q") === "report.txt") {
            return {
              status: 200,
              body: page([
                resource({
                  resourceId: "f-1",
                  name: "report.txt",
                  type: "file",
                  path: "/report.txt",
                  parentPath: "/",
                  size: 42,
                }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.method === "GET" && request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/bundle") {
            return {
              status: 200,
              body: page([
                resource({ resourceId: "d-1", name: "bundle", type: "folder", path: "/bundle" }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources") {
          return {
            status: 200,
            body: page([
              resource({ resourceId: "f-1", name: "report.txt", type: "file", size: 42 }),
              resource({ resourceId: "d-1", name: "bundle", type: "folder" }),
            ]),
          };
        }
        if (request.method === "GET" && request.path === "/v1/drive/folders/d-1/resources") {
          return {
            status: 200,
            body: page([
              resource({
                resourceId: "f-2",
                parentId: "d-1",
                name: "inner.txt",
                type: "file",
                size: 12,
              }),
            ]),
          };
        }
        if (request.method === "GET" && request.path === "/v1/drive/resources/f-1") {
          return {
            status: 200,
            body: resource({ resourceId: "f-1", name: "report.txt", type: "file", size: 42 }),
          };
        }
        return { status: 404, body: { code: "NOT_FOUND", message: "Not found" } };
      },
    });
    servers.push(server);

    const single = await runCli(["download", "/report.txt", targetNew, "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(single.exitCode).toBe(0);
    expect(JSON.parse(single.stdout)).toMatchObject({
      ok: true,
      command: "download",
      action: "planned",
      data: {
        remotePath: "/report.txt",
        localPath: targetNew,
        resourceId: "f-1",
        sizeBytes: 42,
        dryRun: true,
        plannedAction: "downloaded",
      },
    });

    const conflict = await runCli(
      ["download", "/report.txt", existingLocal, "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(conflict.exitCode).toBe(5);
    expect(JSON.parse(conflict.stdout)).toMatchObject({
      ok: false,
      error: { kind: "conflict", code: "LOCAL_FILE_EXISTS" },
    });

    const overwriteOk = await runCli(
      ["download", "/report.txt", existingLocal, "--overwrite", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(overwriteOk.exitCode).toBe(0);

    const rec = await runCli(
      ["download", "/bundle", folderTarget, "--recursive", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(rec.exitCode).toBe(0);
    expect(JSON.parse(rec.stdout)).toEqual({
      schemaVersion: 1,
      ok: true,
      command: "download",
      action: "planned",
      data: {
        type: "folder",
        dryRun: true,
        plannedAction: "downloaded",
        remotePath: "/bundle",
        localPath: join(folderTarget, "bundle"),
        resourceId: "d-1",
        filesPlanned: 1,
        foldersPlanned: 1,
        bytesPlanned: 12,
      },
    });

    expect(await readdir(folderTarget)).toEqual([]);
    expect((await readdir(workDir)).sort()).toEqual(["dest", "existing.txt"]);
    expect(server.requests.some((req) => req.path.endsWith("/download"))).toBe(false);
  });

  test("delete, rename, and move --dry-run preview plannedAction and enforce conflicts with zero mutations", async () => {
    const server = await createFakeHttpServer({
      handler: (request) => {
        if (request.method !== "GET") {
          return { status: 500, body: { code: "MUTATION_FORBIDDEN", message: "Unexpected call" } };
        }
        if (request.path === "/v1/search/resources/files") {
          if (request.query.get("q") === "a.txt") {
            return {
              status: 200,
              body: page([
                resource({
                  resourceId: "f-a",
                  name: "a.txt",
                  type: "file",
                  path: "/a.txt",
                  parentPath: "/",
                }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/dir") {
            return {
              status: 200,
              body: page([
                resource({ resourceId: "d-dir", name: "dir", type: "folder", path: "/dir" }),
              ]),
            };
          }
          return { status: 200, body: page([]) };
        }
        if (request.path === "/v1/drive/resources") {
          return {
            status: 200,
            body: page([
              resource({ resourceId: "f-a", name: "a.txt", type: "file" }),
              resource({ resourceId: "f-b", name: "b.txt", type: "file" }),
              resource({ resourceId: "d-dir", name: "dir", type: "folder" }),
            ]),
          };
        }
        if (request.path === "/v1/drive/folders/d-dir/resources") {
          return { status: 200, body: page([]) };
        }
        if (request.path === "/v1/drive/resources/f-a") {
          return {
            status: 200,
            body: resource({ resourceId: "f-a", parentId: "root", name: "a.txt", type: "file" }),
          };
        }
        return { status: 404, body: { code: "NOT_FOUND", message: "Not found" } };
      },
    });
    servers.push(server);

    const del = await runCli(["delete", "/a.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(del.exitCode).toBe(0);
    expect(JSON.parse(del.stdout)).toMatchObject({
      ok: true,
      command: "delete",
      action: "planned",
      data: {
        path: "/a.txt",
        resourceId: "f-a",
        type: "file",
        dryRun: true,
        plannedAction: "deleted",
      },
    });

    const delAbsent = await runCli(
      ["delete", "/missing.txt", "--ignore-missing", "--dry-run", "--json"],
      { MYBOX_BASE_URL: server.baseUrl },
    );
    expect(delAbsent.exitCode).toBe(0);
    expect(JSON.parse(delAbsent.stdout)).toMatchObject({
      ok: true,
      action: "planned",
      data: { path: "/missing.txt", dryRun: true, plannedAction: "already-absent" },
    });

    const delMissing = await runCli(["delete", "/missing.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(delMissing.exitCode).toBe(4);

    const ren = await runCli(["rename", "/a.txt", "c.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(ren.exitCode).toBe(0);
    expect(JSON.parse(ren.stdout)).toMatchObject({
      ok: true,
      command: "rename",
      action: "planned",
      data: {
        resourceId: "f-a",
        type: "file",
        path: "/a.txt",
        newPath: "/c.txt",
        dryRun: true,
        plannedAction: "renamed",
      },
    });

    const renConflict = await runCli(["rename", "/a.txt", "b.txt", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(renConflict.exitCode).toBe(5);
    expect(JSON.parse(renConflict.stdout)).toMatchObject({
      ok: false,
      error: { kind: "conflict", code: "NAME_CONFLICT" },
    });

    const mov = await runCli(["move", "/a.txt", "/dir", "--dry-run", "--json"], {
      MYBOX_BASE_URL: server.baseUrl,
    });
    expect(mov.exitCode).toBe(0);
    expect(JSON.parse(mov.stdout)).toMatchObject({
      ok: true,
      command: "move",
      action: "planned",
      data: {
        resourceId: "f-a",
        type: "file",
        path: "/a.txt",
        newPath: "/dir/a.txt",
        dryRun: true,
        plannedAction: "moved",
      },
    });

    expect(server.requests.every((req) => req.method === "GET")).toBe(true);
  });
});
