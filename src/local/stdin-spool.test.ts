import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { DomainError } from "../errors.ts";
import {
  assertStdinNotTty,
  measureStdin,
  SPOOL_WRITE_CHUNK_BYTES,
  spoolStdinToTempFile,
} from "./stdin-spool.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "myboxctl-stdin-spool-"));
  directories.push(dir);
  return dir;
}

describe("stdin spool boundary", () => {
  test("rejects interactive TTY without creating temp files", async () => {
    const tempDir = await makeTempDir();
    expect(() => assertStdinNotTty({ isTTY: true, stream: Readable.from([]) })).toThrow(
      DomainError,
    );

    await expect(
      spoolStdinToTempFile({
        maxFileBytes: 1024,
        tempDir,
        stdin: { isTTY: true, stream: Readable.from(["ignored"]) },
      }),
    ).rejects.toMatchObject({
      kind: "invalid-arguments",
      code: "STDIN_IS_TTY",
    });

    expect(await readdir(tempDir)).toEqual([]);
  });

  test("spools 0-byte stdin, applies deterministic timestamp, and cleans up", async () => {
    const tempDir = await makeTempDir();
    const fixedNow = Date.UTC(2026, 11, 24, 12, 30, 0);
    const spooled = await spoolStdinToTempFile({
      maxFileBytes: 1024,
      tempDir,
      now: () => fixedNow,
      stdin: { isTTY: false, stream: Readable.from([]) },
    });

    expect(spooled.stats.size).toBe(0);
    expect(Math.trunc(spooled.stats.mtimeMs)).toBe(fixedNow);
    const buf = new Uint8Array(4);
    const read = await spooled.handle.read(buf, 0, 4, 0);
    expect(read.bytesRead).toBe(0);

    await spooled.cleanup();
    await spooled.cleanup();
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("spools multi-chunk stream with 0600 permissions and preserves sibling files on cleanup", async () => {
    const tempDir = await makeTempDir();
    const siblingPath = join(tempDir, "keep-me.txt");
    await writeFile(siblingPath, "keep");

    const chunkSize = SPOOL_WRITE_CHUNK_BYTES + 17;
    const totalBytes = chunkSize * 3 + 123;
    const payload = new Uint8Array(totalBytes);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }

    async function* chunks() {
      for (let offset = 0; offset < payload.length; offset += chunkSize) {
        yield payload.subarray(offset, Math.min(payload.length, offset + chunkSize));
      }
    }

    const spooled = await spoolStdinToTempFile({
      maxFileBytes: totalBytes,
      tempDir,
      stdin: { isTTY: false, stream: chunks() },
    });

    expect(spooled.stats.size).toBe(totalBytes);
    if (process.platform !== "win32") {
      const fileStat = await stat(spooled.tempPath);
      expect(fileStat.mode & 0o777).toBe(0o600);
    }

    const actual = new Uint8Array(totalBytes);
    let readOffset = 0;
    while (readOffset < totalBytes) {
      const res = await spooled.handle.read(
        actual,
        readOffset,
        totalBytes - readOffset,
        readOffset,
      );
      if (res.bytesRead === 0) break;
      readOffset += res.bytesRead;
    }
    expect(readOffset).toBe(totalBytes);
    expect(actual).toEqual(payload);

    await spooled.cleanup();
    expect(await readdir(tempDir)).toEqual(["keep-me.txt"]);
  });

  test("stops immediately when maxFileBytes is exceeded and removes temp file", async () => {
    const tempDir = await makeTempDir();
    let destroyed = false;
    const stream = new Readable({
      read() {
        this.push(new Uint8Array(64));
      },
      destroy(err, callback) {
        destroyed = true;
        callback(err);
      },
    });

    await expect(
      spoolStdinToTempFile({
        maxFileBytes: 100,
        tempDir,
        stdin: { isTTY: false, stream },
      }),
    ).rejects.toMatchObject({
      kind: "invalid-arguments",
      code: "FILE_TOO_LARGE",
    });

    expect(destroyed).toBe(true);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("cleans up temp file on producer error and disk error", async () => {
    const tempDir = await makeTempDir();
    async function* failingStream() {
      yield Buffer.from("partial");
      throw new Error("broken pipe");
    }

    await expect(
      spoolStdinToTempFile({
        maxFileBytes: 1024,
        tempDir,
        stdin: { isTTY: false, stream: failingStream() },
      }),
    ).rejects.toMatchObject({
      kind: "local-file",
      retryable: false,
    });
    expect(await readdir(tempDir)).toEqual([]);

    const missingDir = join(tempDir, "does-not-exist");
    await expect(
      spoolStdinToTempFile({
        maxFileBytes: 1024,
        tempDir: missingDir,
        stdin: { isTTY: false, stream: Readable.from(["abc"]) },
      }),
    ).rejects.toMatchObject({
      kind: "local-file",
      retryable: false,
    });
  });

  test("aborts blocked stdin immediately on AbortSignal and removes temp file", async () => {
    const tempDir = await makeTempDir();
    const controller = new AbortController();
    let destroyed = false;
    const blockedStream = new Readable({
      read() {},
      destroy(err, callback) {
        destroyed = true;
        callback(err);
      },
    });

    const promise = spoolStdinToTempFile({
      maxFileBytes: 1024,
      tempDir,
      signal: controller.signal,
      stdin: { isTTY: false, stream: blockedStream },
    });

    await Bun.sleep(20);
    controller.abort();

    await expect(promise).rejects.toMatchObject({
      kind: "local-file",
      code: "STDIN_INTERRUPTED",
      retryable: false,
    });
    expect(destroyed).toBe(true);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test("measureStdin counts bytes without creating temp files and enforces limit/abort", async () => {
    const fixedNow = Date.UTC(2026, 11, 24, 14, 0, 0);
    const empty = await measureStdin({
      maxFileBytes: 100,
      now: () => fixedNow,
      stdin: { isTTY: false, stream: Readable.from([]) },
    });
    expect(empty).toEqual({ size: 0, modifiedAtMs: fixedNow });

    const multi = await measureStdin({
      maxFileBytes: 100,
      now: () => fixedNow,
      stdin: {
        isTTY: false,
        stream: Readable.from(["hello ", new Uint8Array([119, 111, 114, 108, 100])]),
      },
    });
    expect(multi).toEqual({ size: 11, modifiedAtMs: fixedNow });

    await expect(
      measureStdin({
        maxFileBytes: 4,
        stdin: { isTTY: false, stream: Readable.from(["hello"]) },
      }),
    ).rejects.toMatchObject({ kind: "invalid-arguments", code: "FILE_TOO_LARGE" });

    const controller = new AbortController();
    const blocked = new Readable({ read() {} });
    const abortedPromise = measureStdin({
      maxFileBytes: 100,
      signal: controller.signal,
      stdin: { isTTY: false, stream: blocked },
    });
    await Bun.sleep(10);
    controller.abort();
    await expect(abortedPromise).rejects.toMatchObject({
      kind: "local-file",
      code: "STDIN_INTERRUPTED",
    });
  });
});
