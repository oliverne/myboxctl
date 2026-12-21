import type { Stats } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { DomainError } from "../errors.ts";

export type PreparedDownloadFile = {
  localPath: string;
  destinationPath: string;
  tempPath: string;
  handle: Awaited<ReturnType<typeof open>>;
  destinationStats?: Stats;
};

function localFileError(message: string, cause?: unknown): DomainError {
  return new DomainError("local-file", message, { cause, retryable: false });
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function sameFile(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

async function destinationStats(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw localFileError("The local download destination could not be inspected.", error);
  }
}

export type ValidatedDownloadDestination = {
  destinationPath: string;
  parentPath: string;
  existingStats?: Stats;
};

/** Validate the local download parent directory and destination without creating any files. */
export async function validateDownloadDestination(
  localPath: string,
  overwrite: boolean,
): Promise<ValidatedDownloadDestination> {
  const destinationPath = resolve(localPath);
  const parentPath = dirname(destinationPath);
  let parent: Stats;
  try {
    parent = await lstat(parentPath);
  } catch (error) {
    const errnoCode = (error as NodeJS.ErrnoException | undefined)?.code;
    if (errnoCode === "ENOENT") {
      throw new DomainError("local-file", "The local download parent directory does not exist.", {
        cause: error,
        retryable: false,
        code: "DESTINATION_DIR_MISSING",
      });
    }
    if (errnoCode === "ENOTDIR") {
      throw new DomainError("local-file", "The local download parent is not a real directory.", {
        cause: error,
        retryable: false,
        code: "DESTINATION_NOT_DIRECTORY",
      });
    }
    throw localFileError("The local download parent directory could not be inspected.", error);
  }
  if (parent.isSymbolicLink() || !parent.isDirectory()) {
    throw new DomainError("local-file", "The local download parent is not a real directory.", {
      retryable: false,
      code: "DESTINATION_NOT_DIRECTORY",
    });
  }

  const existing = await destinationStats(destinationPath);
  if (existing !== undefined && !existing.isFile()) {
    throw localFileError("The local download destination is not a regular file.");
  }
  if (existing !== undefined && !overwrite) {
    throw new DomainError("conflict", "The local download destination already exists.", {
      code: "LOCAL_FILE_EXISTS",
    });
  }

  return {
    destinationPath,
    parentPath,
    ...(existing === undefined ? {} : { existingStats: existing }),
  };
}

export async function prepareDownloadFile(
  localPath: string,
  overwrite: boolean,
): Promise<PreparedDownloadFile> {
  const { destinationPath, parentPath, existingStats } = await validateDownloadDestination(
    localPath,
    overwrite,
  );

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const tempPath = resolve(
      parentPath,
      `.${basename(destinationPath)}.myboxctl-${crypto.randomUUID()}.tmp`,
    );
    try {
      const handle = await open(tempPath, "wx", 0o600);
      return {
        localPath,
        destinationPath,
        tempPath,
        handle,
        ...(existingStats === undefined ? {} : { destinationStats: existingStats }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
        throw localFileError("A temporary download file could not be created.", error);
      }
    }
  }
  throw localFileError("A unique temporary download file could not be created.");
}

export async function commitDownloadFile(file: PreparedDownloadFile): Promise<void> {
  if (file.destinationStats === undefined) {
    try {
      await link(file.tempPath, file.destinationPath);
      await unlink(file.tempPath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
        throw new DomainError(
          "conflict",
          "The local download destination was created concurrently.",
          { code: "LOCAL_FILE_EXISTS" },
        );
      }
      throw localFileError("The downloaded file could not be committed.", error);
    }
  }

  const current = await destinationStats(file.destinationPath);
  if (current === undefined || !current.isFile() || !sameFile(file.destinationStats, current)) {
    throw new DomainError("conflict", "The local download destination changed during transfer.");
  }
  try {
    await rename(file.tempPath, file.destinationPath);
  } catch (error) {
    throw localFileError(
      "The downloaded file could not atomically replace the destination.",
      error,
    );
  }
}

export async function removeDownloadTemp(file: PreparedDownloadFile): Promise<void> {
  await unlink(file.tempPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
}
