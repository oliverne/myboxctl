import type { Stats } from "node:fs";
import { type FileHandle, open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DomainError, redactSensitiveText } from "../errors.ts";
import type { EventSink } from "../observability.ts";

export const SPOOL_WRITE_CHUNK_BYTES = 64 * 1024;

export type StdinInput = {
  readonly isTTY?: boolean;
  readonly stream: AsyncIterable<Uint8Array | string> & {
    destroy?: () => void;
    pause?: () => void;
  };
};

export type SpooledStdinFile = {
  readonly tempPath: string;
  readonly handle: FileHandle;
  readonly stats: Stats;
  cleanup: () => Promise<void>;
};

export type SpoolStdinOptions = {
  maxFileBytes: number;
  stdin?: StdinInput;
  tempDir?: string;
  signal?: AbortSignal;
  now?: () => number;
  eventSink?: EventSink;
};

function interruptedError(): DomainError {
  return new DomainError(
    "local-file",
    "The stdin upload was interrupted before transfer completed.",
    {
      code: "STDIN_INTERRUPTED",
      retryable: false,
    },
  );
}

function fileTooLargeError(): DomainError {
  return new DomainError(
    "invalid-arguments",
    "The stdin upload exceeds the MYBOX maximum file size.",
    {
      code: "FILE_TOO_LARGE",
    },
  );
}

export function assertStdinNotTty(stdin?: StdinInput): void {
  const isTty = stdin?.isTTY ?? process.stdin.isTTY === true;
  if (isTty) {
    throw new DomainError(
      "invalid-arguments",
      "Stdin upload requires piped or redirected input, not an interactive terminal.",
      { code: "STDIN_IS_TTY" },
    );
  }
}

async function openExclusiveTempFile(
  tempDir: string,
): Promise<{ tempPath: string; handle: FileHandle }> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const tempPath = join(tempDir, `.myboxctl-stdin-${crypto.randomUUID()}.tmp`);
    try {
      const handle = await open(tempPath, "wx+", 0o600);
      return { tempPath, handle };
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
        throw new DomainError("local-file", "A temporary stdin spool file could not be created.", {
          cause: error,
          retryable: false,
        });
      }
    }
  }
  throw new DomainError("local-file", "A unique temporary stdin spool file could not be created.", {
    retryable: false,
  });
}

async function writeChunkToHandle(
  handle: FileHandle,
  bytes: Uint8Array,
  startOffset: number,
  signal?: AbortSignal,
): Promise<number> {
  let chunkOffset = 0;
  let position = startOffset;

  while (chunkOffset < bytes.byteLength) {
    if (signal?.aborted) {
      throw interruptedError();
    }
    const targetEnd = Math.min(bytes.byteLength, chunkOffset + SPOOL_WRITE_CHUNK_BYTES);
    let written = 0;
    try {
      const result = await handle.write(bytes, chunkOffset, targetEnd - chunkOffset, position);
      written = result.bytesWritten;
    } catch (error) {
      throw new DomainError("local-file", "The temporary stdin spool file could not be written.", {
        cause: error,
        retryable: false,
      });
    }
    if (written <= 0) {
      throw new DomainError(
        "local-file",
        "The temporary stdin spool file write made no progress.",
        { retryable: false },
      );
    }
    chunkOffset += written;
    position += written;
  }

  return position;
}

async function iterateStdinChunks(
  stream: StdinInput["stream"],
  maxFileBytes: number,
  signal: AbortSignal | undefined,
  onChunk: (bytes: Uint8Array, bytesSoFar: number) => Promise<number>,
): Promise<number> {
  if (signal?.aborted) {
    throw interruptedError();
  }

  const iterator = stream[Symbol.asyncIterator]();
  let abortListener: (() => void) | undefined;
  let abortPromise: Promise<never> | undefined;

  if (signal !== undefined) {
    abortPromise = new Promise<never>((_resolve, reject) => {
      abortListener = () => {
        stream.destroy?.();
        reject(interruptedError());
      };
      signal.addEventListener("abort", abortListener, { once: true });
    });
    abortPromise.catch(() => undefined);
  }

  let totalBytes = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        throw interruptedError();
      }
      const nextPromise = iterator.next();
      let step: IteratorResult<Uint8Array | string>;
      try {
        step =
          abortPromise === undefined
            ? await nextPromise
            : await Promise.race([nextPromise, abortPromise]);
      } catch (error) {
        if (error instanceof DomainError) {
          nextPromise.catch(() => undefined);
          throw error;
        }
        throw new DomainError("local-file", "The stdin stream could not be read.", {
          cause: error,
          retryable: false,
        });
      }

      if (step.done) {
        return totalBytes;
      }

      const raw = step.value;
      const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
      if (totalBytes + bytes.byteLength > maxFileBytes) {
        stream.destroy?.();
        throw fileTooLargeError();
      }

      totalBytes = await onChunk(bytes, totalBytes);
    }
  } finally {
    if (signal !== undefined && abortListener !== undefined) {
      signal.removeEventListener("abort", abortListener);
    }
  }
}

export async function spoolStdinToTempFile(options: SpoolStdinOptions): Promise<SpooledStdinFile> {
  assertStdinNotTty(options.stdin);
  if (options.signal?.aborted) {
    throw interruptedError();
  }

  const tempDir = options.tempDir ?? tmpdir();
  const { tempPath, handle } = await openExclusiveTempFile(tempDir);

  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== undefined) {
      return cleanupPromise;
    }
    cleanupPromise = (async () => {
      let firstError: unknown;
      try {
        await handle.close();
      } catch (error) {
        firstError = error;
      }
      try {
        await unlink(tempPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
          firstError ??= error;
        }
      }
      if (firstError !== undefined) {
        throw firstError;
      }
    })();
    return cleanupPromise;
  };

  const stream: StdinInput["stream"] = options.stdin?.stream ?? process.stdin;
  try {
    const bytesWritten = await iterateStdinChunks(
      stream,
      options.maxFileBytes,
      options.signal,
      async (bytes, bytesSoFar) => writeChunkToHandle(handle, bytes, bytesSoFar, options.signal),
    );

    const completedAt = new Date((options.now ?? Date.now)());
    try {
      await handle.utimes(completedAt, completedAt);
      await handle.sync();
      const stats = await handle.stat();
      if (!stats.isFile() || !Number.isSafeInteger(stats.size) || stats.size !== bytesWritten) {
        throw new DomainError(
          "local-file",
          "The temporary stdin spool file could not be verified after writing.",
          { retryable: false },
        );
      }
      return { tempPath, handle, stats, cleanup };
    } catch (error) {
      if (error instanceof DomainError) {
        throw error;
      }
      throw new DomainError(
        "local-file",
        "The temporary stdin spool file could not be finalized.",
        {
          cause: error,
          retryable: false,
        },
      );
    }
  } catch (error) {
    stream.destroy?.();
    try {
      await cleanup();
    } catch (cleanupError) {
      const code = redactSensitiveText(
        (cleanupError as NodeJS.ErrnoException | undefined)?.code ?? "UNKNOWN",
      );
      options.eventSink?.emit({
        type: "event",
        level: "warning",
        event: "upload.spool-cleanup-failed",
        data: { code },
      });
    }
    throw error;
  }
}

export async function measureStdin(
  options: Omit<SpoolStdinOptions, "tempDir" | "eventSink">,
): Promise<{ size: number; modifiedAtMs: number }> {
  assertStdinNotTty(options.stdin);
  const stream: StdinInput["stream"] = options.stdin?.stream ?? process.stdin;
  const size = await iterateStdinChunks(
    stream,
    options.maxFileBytes,
    options.signal,
    async (bytes, bytesSoFar) => bytesSoFar + bytes.byteLength,
  );
  return {
    size,
    modifiedAtMs: (options.now ?? Date.now)(),
  };
}
