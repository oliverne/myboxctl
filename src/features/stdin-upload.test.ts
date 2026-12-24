import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  createFakeHttpServer,
  type FakeHttpServer,
  type RecordedRequest,
} from "../../test/http/server.ts";
import { DomainError } from "../errors.ts";
import { MyboxClient } from "../mybox/client.ts";
import { MyboxUploader } from "../mybox/upload.ts";
import type { ObservabilityEventInput } from "../observability.ts";
import { RemoteResolver } from "../remote/resolver.ts";
import type { UploadDependencies } from "./upload.ts";
import { runUploadCommand } from "./upload-command.ts";

const servers: FakeHttpServer[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix = "myboxctl-stdin-upload-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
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

function searchPage(resources: unknown[] = []) {
  return { resources, responseMetaData: {} };
}

function makeDeps(baseUrl: string, extra: Partial<UploadDependencies> = {}): UploadDependencies {
  const client = new MyboxClient({
    pat: "test-pat",
    baseUrl,
    timeoutMs: 5_000,
  });
  return {
    client,
    resolver: new RemoteResolver(client),
    uploader: new MyboxUploader(),
    timeoutMs: 5_000,
    ...extra,
  };
}

describe("stdin upload feature", () => {
  test("rejects invalid argument combinations and TTY before any HTTP or stdin read", async () => {
    const server = await createFakeHttpServer();
    servers.push(server);

    let readCount = 0;
    const trackedStream = {
      async *[Symbol.asyncIterator]() {
        readCount += 1;
        yield Buffer.from("should-not-read");
      },
    };
    const deps = makeDeps(server.baseUrl, {
      stdin: { isTTY: false, stream: trackedStream },
    });

    await expect(runUploadCommand("-", undefined, {}, deps)).rejects.toMatchObject({
      kind: "invalid-arguments",
    });
    await expect(runUploadCommand("-", "/", {}, deps)).rejects.toMatchObject({
      kind: "invalid-arguments",
      code: "ROOT_OPERATION_FORBIDDEN",
    });
    await expect(runUploadCommand("-", "/notes/", {}, deps)).rejects.toMatchObject({
      kind: "invalid-arguments",
    });
    await expect(
      runUploadCommand("-", "/notes/out.txt", { recursive: true }, deps),
    ).rejects.toMatchObject({
      kind: "invalid-arguments",
    });
    await expect(
      runUploadCommand("-", "/notes/out.txt", { checkpoint: "/tmp/cp.json" }, deps),
    ).rejects.toMatchObject({
      kind: "invalid-arguments",
    });
    await expect(
      runUploadCommand("-", "/notes/out.txt", { resume: "/tmp/cp.json" }, deps),
    ).rejects.toMatchObject({
      kind: "invalid-arguments",
    });

    const ttyDeps = makeDeps(server.baseUrl, {
      stdin: { isTTY: true, stream: trackedStream },
    });
    await expect(runUploadCommand("-", "/notes/out.txt", {}, ttyDeps)).rejects.toMatchObject({
      kind: "invalid-arguments",
      code: "STDIN_IS_TTY",
    });

    expect(server.requests).toHaveLength(0);
    expect(readCount).toBe(0);
  });

  test("does not read stdin on preflight folder/parent conflicts and defers existing file detail comparison until after spool EOF", async () => {
    const tempDir = await makeTempDir();
    const order: string[] = [];

    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse() };
        }
        if (request.path === "/v1/search/resources/folders") {
          const path = request.query.get("path");
          if (path === "/existing-dir") {
            return {
              body: searchPage([
                {
                  resourceId: "dir-1",
                  name: "existing-dir",
                  type: "folder",
                  path: "/existing-dir",
                },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path === "/v1/search/resources/files") {
          const q = request.query.get("q");
          if (q === "file-parent") {
            return {
              body: searchPage([
                {
                  resourceId: "file-parent-id",
                  name: "file-parent",
                  type: "file",
                  path: "/file-parent",
                  parentPath: "/",
                },
              ]),
            };
          }
          if (q === "same.txt") {
            return {
              body: searchPage([
                {
                  resourceId: "file-same-id",
                  name: "same.txt",
                  type: "file",
                  path: "/same.txt",
                  parentPath: "/",
                },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path === "/v1/drive/resources/file-same-id") {
          order.push("getResource:file-same-id");
          return {
            body: {
              resourceId: "file-same-id",
              parentId: "root",
              name: "same.txt",
              type: "file",
              size: 5,
              createdAt: "2026-12-24T00:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        if (request.method === "POST") {
          return { status: 500, body: { code: "UNEXPECTED_POST", message: "unexpected post" } };
        }
        return { body: searchPage() };
      },
    });
    servers.push(server);

    let readCount = 0;
    const unreadStream = {
      async *[Symbol.asyncIterator]() {
        readCount += 1;
        yield Buffer.from("should-not-read");
      },
    };
    const deps = makeDeps(server.baseUrl, {
      tempDir,
      stdin: { isTTY: false, stream: unreadStream },
    });

    await expect(runUploadCommand("-", "/existing-dir", {}, deps)).rejects.toMatchObject({
      kind: "conflict",
      code: "TARGET_IS_DIRECTORY",
    });
    await expect(runUploadCommand("-", "/missing-parent/file.txt", {}, deps)).rejects.toMatchObject(
      {
        kind: "not-found",
        code: "DESTINATION_DIR_MISSING",
      },
    );
    await expect(
      runUploadCommand("-", "/file-parent/sub/file.txt", { mkdir: true }, deps),
    ).rejects.toMatchObject({
      kind: "conflict",
      code: "DESTINATION_NOT_DIRECTORY",
    });

    expect(readCount).toBe(0);
    expect(server.requests.filter((r) => r.method === "POST")).toHaveLength(0);

    const sameStream = {
      async *[Symbol.asyncIterator]() {
        order.push("stdin:read");
        yield Buffer.from("hello");
        order.push("stdin:eof");
      },
    };
    const skipResult = await runUploadCommand(
      "-",
      "/same.txt",
      {},
      makeDeps(server.baseUrl, {
        tempDir,
        now: () => Date.UTC(2026, 11, 24, 12, 0, 0),
        stdin: { isTTY: false, stream: sameStream },
      }),
    );

    expect(skipResult).toMatchObject({
      action: "skipped",
      data: { path: "/same.txt", reason: "remote-is-current", sizeBytes: 5 },
    });
    expect(order).toEqual(["stdin:read", "stdin:eof", "getResource:file-same-id"]);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("uploads with exact NFC remote basename and creates --mkdir parent only after spool succeeds", async () => {
    const tempDir = await makeTempDir();
    const order: string[] = [];
    let uploadReservationBody: Record<string, unknown> | undefined;
    let multipartBodyText = "";

    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(100) };
        }
        if (request.path.startsWith("/v1/search/resources/")) {
          return { body: searchPage() };
        }
        if (request.method === "POST" && request.path === "/v1/drive/folders") {
          order.push("mkdir");
          return {
            status: 201,
            body: { resourceId: "folder-1", name: "notes", parentId: "root" },
          };
        }
        if (request.method === "POST" && request.path === "/v1/drive/files") {
          order.push("createUpload");
          uploadReservationBody = JSON.parse(request.bodyText) as Record<string, unknown>;
          return {
            status: 201,
            body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
          };
        }
        if (request.method === "POST" && request.path === "/storage/upload") {
          order.push("uploadContent");
          multipartBodyText = request.bodyText;
          return {
            body: { resourceId: "file-1", name: "한글.txt", fileSize: 11 },
          };
        }
        if (request.path === "/v1/drive/resources/file-1") {
          return {
            body: {
              resourceId: "file-1",
              parentId: "folder-1",
              name: "한글.txt",
              type: "file",
              size: 11,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected" } };
      },
    });
    servers.push(server);

    const nfdName = "\u1112\u1161\u11ab\u1100\u1173\u11af.txt";
    const failingStdin = {
      async *[Symbol.asyncIterator]() {
        order.push("stdin:fail");
        yield Buffer.from("abc");
        throw new Error("producer failed");
      },
    };
    await expect(
      runUploadCommand(
        "-",
        `/notes/${nfdName}`,
        { mkdir: true },
        makeDeps(server.baseUrl, { tempDir, stdin: { isTTY: false, stream: failingStdin } }),
      ),
    ).rejects.toMatchObject({ kind: "local-file" });
    expect(order).toEqual(["stdin:fail"]);
    expect(await readdir(tempDir)).toEqual([]);

    order.length = 0;
    const validStdin = {
      async *[Symbol.asyncIterator]() {
        order.push("stdin:read");
        yield Buffer.from("hello world");
      },
    };
    const result = await runUploadCommand(
      "-",
      `/notes/${nfdName}`,
      { mkdir: true },
      makeDeps(server.baseUrl, { tempDir, stdin: { isTTY: false, stream: validStdin } }),
    );

    expect(result).toMatchObject({
      action: "uploaded",
      data: { path: "/notes/한글.txt", resourceId: "file-1", sizeBytes: 11 },
    });
    expect(order).toEqual(["stdin:read", "mkdir", "createUpload", "uploadContent"]);
    expect(uploadReservationBody?.fileName).toBe("한글.txt");
    expect(multipartBodyText).toContain('filename="한글.txt"');
    expect(multipartBodyText).not.toContain(".myboxctl-stdin-");
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("handles REMOTE_NEWER, --force overwrite, and single-run content resume", async () => {
    const tempDir = await makeTempDir();
    let uploadAttempts = 0;
    let resumeUploadHeaders: Record<string, string> = {};
    let resumeBody = "";

    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse() };
        }
        if (request.path === "/v1/search/resources/folders") {
          return { body: searchPage() };
        }
        if (request.path === "/v1/search/resources/files") {
          return {
            body: searchPage([
              {
                resourceId: "file-1",
                name: "data.bin",
                type: "file",
                path: "/data.bin",
                parentPath: "/",
              },
            ]),
          };
        }
        if (request.path === "/v1/drive/resources/file-1") {
          return {
            body: {
              resourceId: "file-1",
              parentId: "root",
              name: "data.bin",
              type: "file",
              size: 10,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:01:00Z",
              accessedAt: "2026-12-24T12:01:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        if (request.method === "POST" && request.path === "/v1/drive/files") {
          uploadAttempts += 1;
          return {
            status: 201,
            body: {
              uploadUrl: `${server.baseUrl}/storage/upload`,
              offset: uploadAttempts === 1 ? 0 : 4,
            },
          };
        }
        if (request.method === "POST" && request.path === "/storage/upload") {
          if (uploadAttempts === 1) {
            return { status: 503, body: { code: "TEMPORARY", message: "retry" } };
          }
          resumeUploadHeaders = request.headers;
          resumeBody = request.bodyText;
          return {
            body: { resourceId: "file-1", name: "data.bin", fileSize: 10 },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected" } };
      },
    });
    servers.push(server);

    const fixedNow = Date.UTC(2026, 11, 24, 12, 0, 0);
    await expect(
      runUploadCommand(
        "-",
        "/data.bin",
        {},
        makeDeps(server.baseUrl, {
          tempDir,
          now: () => fixedNow,
          stdin: { isTTY: false, stream: Readable.from(["0123456789"]) },
        }),
      ),
    ).rejects.toMatchObject({ kind: "conflict", code: "REMOTE_NEWER" });

    const events: ObservabilityEventInput[] = [];
    const forced = await runUploadCommand(
      "-",
      "/data.bin",
      { force: true },
      makeDeps(server.baseUrl, {
        tempDir,
        now: () => fixedNow,
        stdin: { isTTY: false, stream: Readable.from(["0123456789"]) },
        eventSink: { emit: (event) => events.push(event) },
      }),
    );

    expect(forced).toMatchObject({
      action: "overwritten",
      data: { path: "/data.bin", resourceId: "file-1", sizeBytes: 10, reason: "forced" },
    });
    expect(uploadAttempts).toBe(2);
    expect(resumeUploadHeaders["content-range"]).toBe("4-9/10");
    expect(resumeBody).toContain("456789\r\n--");
    expect(events.map((e) => e.event)).toContain("upload.resume");
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("supports --dry-run with zero mutations and zero temp files", async () => {
    const tempDir = await makeTempDir();
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.method !== "GET") {
          return { status: 500, body: { code: "MUTATION_FORBIDDEN", message: "no mutations" } };
        }
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse(100) };
        }
        return { body: searchPage() };
      },
    });
    servers.push(server);

    const planned = await runUploadCommand(
      "-",
      "/planned/out.txt",
      { mkdir: true, dryRun: true },
      makeDeps(server.baseUrl, {
        tempDir,
        stdin: { isTTY: false, stream: Readable.from(["dry-run-body"]) },
      }),
    );

    expect(planned).toMatchObject({
      action: "planned",
      data: {
        path: "/planned/out.txt",
        resourceId: null,
        sizeBytes: 12,
        dryRun: true,
        plannedAction: "uploaded",
      },
    });
    expect(server.requests.every((r) => r.method === "GET")).toBe(true);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("treats ./- as a regular file path, not stdin", async () => {
    const dir = await makeTempDir();
    const dashFile = join(dir, "-");
    await writeFile(dashFile, "dash-content");
    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") return { body: storageResponse() };
        if (request.path.startsWith("/v1/search/resources/")) return { body: searchPage() };
        if (request.path === "/v1/drive/files") {
          return {
            status: 201,
            body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
          };
        }
        if (request.path === "/storage/upload") {
          return { body: { resourceId: "f-dash", name: "-", fileSize: 12 } };
        }
        if (request.path === "/v1/drive/resources/f-dash") {
          return {
            body: {
              resourceId: "f-dash",
              parentId: "root",
              name: "-",
              type: "file",
              size: 12,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected" } };
      },
    });
    servers.push(server);

    const prevCwd = process.cwd();
    process.chdir(dir);
    try {
      const result = await runUploadCommand(
        "./-",
        undefined,
        {},
        makeDeps(server.baseUrl, {
          stdin: {
            isTTY: true,
            stream: {
              [Symbol.asyncIterator]() {
                return {
                  async next() {
                    throw new DomainError("unexpected", "stdin should not be read");
                  },
                };
              },
            },
          },
        }),
      );
      expect(result).toMatchObject({
        action: "uploaded",
        data: { path: "/-", resourceId: "f-dash", sizeBytes: 12 },
      });
    } finally {
      process.chdir(prevCwd);
    }
  });

  const testPosix = process.platform === "win32" ? test.skip : test;
  testPosix(
    "emits upload.spool-cleanup-failed warning without masking result or error",
    async () => {
      const tempDir = await makeTempDir();
      let shouldFailUpload = false;
      const server = await createFakeHttpServer({
        handler: async (request: RecordedRequest) => {
          if (request.path === "/v1/drive/storage") return { body: storageResponse() };
          if (request.path.startsWith("/v1/search/resources/")) return { body: searchPage() };
          if (request.method === "POST" && request.path === "/v1/drive/files") {
            await chmod(tempDir, 0o500);
            if (shouldFailUpload) {
              return { status: 400, body: { code: "BAD_REQUEST", message: "bad" } };
            }
            return {
              status: 201,
              body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
            };
          }
          if (request.method === "POST" && request.path === "/storage/upload") {
            return { body: { resourceId: "f-warn", name: "warn.txt", fileSize: 5 } };
          }
          if (request.path === "/v1/drive/resources/f-warn") {
            return {
              body: {
                resourceId: "f-warn",
                parentId: "root",
                name: "warn.txt",
                type: "file",
                size: 5,
                createdAt: "2026-12-24T12:00:00Z",
                modifiedAt: "2026-12-24T12:00:00Z",
                accessedAt: "2026-12-24T12:00:00Z",
                isFavorite: false,
                isHidden: false,
                lastModifiedBy: "tester",
              },
            };
          }
          return { status: 500, body: { code: "UNEXPECTED", message: "unexpected" } };
        },
      });
      servers.push(server);

      const events: ObservabilityEventInput[] = [];
      try {
        const okResult = await runUploadCommand(
          "-",
          "/warn.txt",
          {},
          makeDeps(server.baseUrl, {
            tempDir,
            stdin: { isTTY: false, stream: Readable.from(["hello"]) },
            eventSink: { emit: (event) => events.push(event) },
          }),
        );
        expect(okResult).toMatchObject({ action: "uploaded", data: { path: "/warn.txt" } });
        expect(
          events.some((e) => e.event === "upload.spool-cleanup-failed" && e.level === "warning"),
        ).toBe(true);
      } finally {
        await chmod(tempDir, 0o700);
      }

      events.length = 0;
      shouldFailUpload = true;
      try {
        await expect(
          runUploadCommand(
            "-",
            "/warn.txt",
            {},
            makeDeps(server.baseUrl, {
              tempDir,
              stdin: { isTTY: false, stream: Readable.from(["hello"]) },
              eventSink: { emit: (event) => events.push(event) },
            }),
          ),
        ).rejects.toMatchObject({ kind: "invalid-arguments" });
        expect(
          events.some((e) => e.event === "upload.spool-cleanup-failed" && e.level === "warning"),
        ).toBe(true);
      } finally {
        await chmod(tempDir, 0o700);
      }
    },
  );

  test("re-resolves target and parent after spooling when remote state changes mid-stream", async () => {
    const tempDir = await makeTempDir();
    const fixedNow = Date.UTC(2026, 11, 24, 12, 0, 0);
    let trashedMidStream = false;
    let parentReplacedMidStream = false;
    let capturedCreateBody: Record<string, unknown> | undefined;

    const server = await createFakeHttpServer({
      handler: (request: RecordedRequest) => {
        if (request.path === "/v1/drive/storage") {
          return { body: storageResponse() };
        }
        if (request.path === "/v1/search/resources/folders") {
          if (request.query.get("path") === "/dir") {
            return {
              body: searchPage([
                {
                  resourceId: parentReplacedMidStream ? "parent-new" : "parent-old",
                  name: "dir",
                  type: "folder",
                  path: "/dir",
                },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path === "/v1/search/resources/files") {
          const q = request.query.get("q");
          if (q === "recheck.txt" && !trashedMidStream) {
            return {
              body: searchPage([
                {
                  resourceId: "file-old",
                  name: "recheck.txt",
                  type: "file",
                  path: "/recheck.txt",
                  parentPath: "/",
                },
              ]),
            };
          }
          return { body: searchPage() };
        }
        if (request.path === "/v1/drive/resources/file-old") {
          return {
            body: {
              resourceId: "file-old",
              parentId: "root",
              name: "recheck.txt",
              type: "file",
              size: 5,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        if (request.method === "POST" && request.path === "/v1/drive/files") {
          capturedCreateBody = JSON.parse(request.bodyText) as Record<string, unknown>;
          return {
            status: 201,
            body: { uploadUrl: `${server.baseUrl}/storage/upload`, offset: 0 },
          };
        }
        if (request.method === "POST" && request.path === "/storage/upload") {
          return {
            body: {
              resourceId: "file-new",
              name: (capturedCreateBody?.fileName as string | undefined) ?? "recheck.txt",
              fileSize: 5,
            },
          };
        }
        if (request.path === "/v1/drive/resources/file-new") {
          return {
            body: {
              resourceId: "file-new",
              parentId: parentReplacedMidStream ? "parent-new" : "root",
              name: (capturedCreateBody?.fileName as string | undefined) ?? "recheck.txt",
              type: "file",
              size: 5,
              createdAt: "2026-12-24T12:00:00Z",
              modifiedAt: "2026-12-24T12:00:00Z",
              accessedAt: "2026-12-24T12:00:00Z",
              isFavorite: false,
              isHidden: false,
              lastModifiedBy: "tester",
            },
          };
        }
        return { status: 500, body: { code: "UNEXPECTED", message: "unexpected" } };
      },
    });
    servers.push(server);

    const trashedStream = {
      async *[Symbol.asyncIterator]() {
        trashedMidStream = true;
        yield Buffer.from("hello");
      },
    };
    const reuploaded = await runUploadCommand(
      "-",
      "/recheck.txt",
      {},
      makeDeps(server.baseUrl, {
        tempDir,
        now: () => fixedNow,
        stdin: { isTTY: false, stream: trashedStream },
      }),
    );
    expect(reuploaded).toMatchObject({
      action: "uploaded",
      data: { path: "/recheck.txt", resourceId: "file-new", sizeBytes: 5, reason: "remote-absent" },
    });

    const parentChangedStream = {
      async *[Symbol.asyncIterator]() {
        parentReplacedMidStream = true;
        yield Buffer.from("hello");
      },
    };
    const underNewParent = await runUploadCommand(
      "-",
      "/dir/child.txt",
      {},
      makeDeps(server.baseUrl, {
        tempDir,
        now: () => fixedNow,
        stdin: { isTTY: false, stream: parentChangedStream },
      }),
    );
    expect(underNewParent).toMatchObject({
      action: "uploaded",
      data: { path: "/dir/child.txt", resourceId: "file-new", sizeBytes: 5 },
    });
    expect(capturedCreateBody?.parentId).toBe("parent-new");
  });
});
