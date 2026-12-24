import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename } from "node:path";

import { DomainError, redactSensitiveText } from "../errors.ts";
import { assertStdinNotTty, measureStdin, spoolStdinToTempFile } from "../local/stdin-spool.ts";
import { parseRemoteDestination } from "../remote/destination.ts";
import { canonicalRemotePath, parseRemotePath } from "../remote/path.ts";
import { runEnsureDir, verifyDirectoryCreatable } from "./ensure-dir.ts";
import { type PutData, type PutResult, runPut } from "./put/command.ts";
import { type RecursiveUploadResult, runRecursiveUpload } from "./recursive-upload.ts";
import type { UploadDependencies } from "./upload.ts";

export type UploadCommandOptions = {
  force?: boolean;
  mkdir?: boolean;
  recursive?: boolean;
  checkpoint?: string;
  resume?: string;
  dryRun?: boolean;
};

export type UploadCommandResult =
  | {
      action: "uploaded" | "overwritten" | "skipped";
      data: Omit<PutData, "size"> & { sizeBytes: number };
    }
  | {
      action: "planned";
      data: Omit<PutData, "size" | "resourceId"> & {
        resourceId: string | null;
        sizeBytes: number;
        dryRun: true;
        plannedAction: "uploaded" | "overwritten" | "skipped";
      };
    }
  | RecursiveUploadResult;

function localBaseName(localPath: string): string {
  const value = basename(localPath);
  if (value.length === 0 || value === "." || value === "..") {
    throw new DomainError(
      "local-file",
      `The local upload file has no usable basename: ${localPath}.`,
    );
  }
  return value;
}

function childPath(parentPath: string, name: string): string {
  return parentPath === "/" ? `/${name}` : `${parentPath}/${name}`;
}

export async function resolveUploadDestination(
  localPath: string,
  remoteDestination: string | undefined,
  options: UploadCommandOptions,
  dependencies: UploadDependencies,
): Promise<string> {
  const name = localBaseName(localPath);
  if (remoteDestination === undefined) {
    return childPath("/", name);
  }

  const destination = parseRemoteDestination(remoteDestination);
  if (destination.path.kind === "root") {
    return childPath("/", name);
  }

  const resolution = await dependencies.resolver.resolveCanonical(destination.path);
  if (resolution.kind === "found") {
    if (resolution.resource.type.toLowerCase() === "folder") {
      return childPath(canonicalRemotePath(destination.path).normalized, name);
    }
    if (destination.directoryIntent) {
      throw new DomainError(
        "conflict",
        `The upload destination is a file, not a directory: ${destination.path.normalized}.`,
        { code: "DESTINATION_NOT_DIRECTORY" },
      );
    }
    return canonicalRemotePath(destination.path).normalized;
  }

  if (destination.directoryIntent) {
    if (!options.mkdir) {
      throw new DomainError(
        "not-found",
        `The remote upload directory was not found: ${destination.path.normalized}.`,
        { code: "DESTINATION_DIR_MISSING" },
      );
    }
    if (options.dryRun) {
      await verifyDirectoryCreatable(destination.path.normalized, dependencies.resolver);
    } else {
      await runEnsureDir(destination.path.normalized, dependencies.resolver);
    }
    return childPath(canonicalRemotePath(destination.path).normalized, name);
  }

  return canonicalRemotePath(destination.path).normalized;
}

function formatPutResult(result: PutResult): UploadCommandResult {
  if (result.action === "planned") {
    return {
      action: "planned",
      data: {
        path: result.data.path,
        resourceId: result.data.resourceId,
        modifiedAt: result.data.modifiedAt,
        reason: result.data.reason,
        sizeBytes: result.data.size,
        dryRun: true,
        plannedAction: result.data.plannedAction,
      },
    };
  }
  return {
    action: result.action,
    data: {
      path: result.data.path,
      resourceId: result.data.resourceId,
      modifiedAt: result.data.modifiedAt,
      reason: result.data.reason,
      sizeBytes: result.data.size,
    },
  };
}

async function runStdinUpload(
  remoteDestination: string | undefined,
  options: UploadCommandOptions,
  dependencies: UploadDependencies,
): Promise<UploadCommandResult> {
  if (options.recursive) {
    throw new DomainError("invalid-arguments", "Stdin upload cannot be combined with --recursive.");
  }
  if (options.checkpoint !== undefined || options.resume !== undefined) {
    throw new DomainError(
      "invalid-arguments",
      "--checkpoint and --resume require a directory source with --recursive.",
    );
  }
  if (remoteDestination === undefined) {
    throw new DomainError(
      "invalid-arguments",
      "Stdin upload requires an explicit remote file destination.",
    );
  }

  const destination = parseRemoteDestination(remoteDestination);
  if (destination.path.kind === "root") {
    throw new DomainError(
      "invalid-arguments",
      "A file cannot be uploaded to the remote root path.",
      { code: "ROOT_OPERATION_FORBIDDEN" },
    );
  }
  if (destination.directoryIntent) {
    throw new DomainError(
      "invalid-arguments",
      "Stdin upload requires an exact remote file path without a trailing /.",
    );
  }

  assertStdinNotTty(dependencies.stdin);

  const storage = await dependencies.client.getStorage();
  const target = destination.path;
  const parent = parseRemotePath(target.parentPath);

  if (parent.kind !== "root") {
    if (options.mkdir) {
      await verifyDirectoryCreatable(parent.normalized, dependencies.resolver);
    } else {
      const parentResolution = await dependencies.resolver.resolveCanonical(parent);
      if (parentResolution.kind === "absent") {
        throw new DomainError(
          "not-found",
          `The remote parent directory was not found: ${parent.normalized}.`,
          { code: "DESTINATION_DIR_MISSING" },
        );
      }
      if (
        parentResolution.kind === "found" &&
        parentResolution.resource.type.toLowerCase() !== "folder"
      ) {
        throw new DomainError(
          "conflict",
          `The remote upload parent is not a directory: ${parent.normalized}.`,
          { code: "DESTINATION_NOT_DIRECTORY" },
        );
      }
    }
  }

  const preflightTarget = await dependencies.resolver.resolveForMutation(target);
  if (
    preflightTarget.kind === "found" &&
    preflightTarget.resource.type.toLowerCase() === "folder"
  ) {
    throw new DomainError(
      "conflict",
      `A remote directory already exists at ${target.normalized}.`,
      { code: "TARGET_IS_DIRECTORY" },
    );
  }

  if (options.dryRun) {
    const measured = await measureStdin({
      maxFileBytes: storage.maxFileBytes,
      ...(dependencies.stdin === undefined ? {} : { stdin: dependencies.stdin }),
      ...(dependencies.signal === undefined ? {} : { signal: dependencies.signal }),
      ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
    });
    return formatPutResult(
      await runPut("-", target.normalized, options, dependencies, {
        maxFileBytes: storage.maxFileBytes,
        localSource: { kind: "measured", ...measured },
      }),
    );
  }

  const spooled = await spoolStdinToTempFile({
    maxFileBytes: storage.maxFileBytes,
    ...(dependencies.stdin === undefined ? {} : { stdin: dependencies.stdin }),
    ...(dependencies.tempDir === undefined ? {} : { tempDir: dependencies.tempDir }),
    ...(dependencies.signal === undefined ? {} : { signal: dependencies.signal }),
    ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
    ...(dependencies.eventSink === undefined ? {} : { eventSink: dependencies.eventSink }),
  });

  try {
    return formatPutResult(
      await runPut("-", target.normalized, options, dependencies, {
        maxFileBytes: storage.maxFileBytes,
        localSource: { kind: "opened-handle", handle: spooled.handle, stats: spooled.stats },
      }),
    );
  } finally {
    try {
      await spooled.cleanup();
    } catch (cleanupError) {
      const code = redactSensitiveText(
        (cleanupError as NodeJS.ErrnoException | undefined)?.code ?? "UNKNOWN",
      );
      dependencies.eventSink?.emit({
        type: "event",
        level: "warning",
        event: "upload.spool-cleanup-failed",
        data: { code },
      });
    }
  }
}

export async function runUploadCommand(
  localPath: string,
  remoteDestination: string | undefined,
  options: UploadCommandOptions,
  dependencies: UploadDependencies,
): Promise<UploadCommandResult> {
  if (options.dryRun && (options.checkpoint !== undefined || options.resume !== undefined)) {
    throw new DomainError(
      "invalid-arguments",
      "--dry-run cannot be combined with --checkpoint or --resume.",
    );
  }
  if (localPath === "-") {
    return runStdinUpload(remoteDestination, options, dependencies);
  }
  let stats: Stats;
  try {
    stats = await lstat(localPath);
  } catch (error) {
    throw new DomainError(
      "local-file",
      `The local upload path could not be inspected: ${localPath}.`,
      { cause: error },
    );
  }
  if (stats.isDirectory() && !stats.isSymbolicLink()) {
    if (options.checkpoint !== undefined && options.resume !== undefined) {
      throw new DomainError("invalid-arguments", "--checkpoint and --resume cannot be combined.");
    }
    if (!options.recursive)
      throw new DomainError("invalid-arguments", "A directory upload requires --recursive.", {
        code: "RECURSIVE_REQUIRED",
      });
    return runRecursiveUpload(localPath, remoteDestination, options, dependencies);
  }
  if (options.checkpoint !== undefined || options.resume !== undefined) {
    throw new DomainError(
      "invalid-arguments",
      "--checkpoint and --resume require a directory source with --recursive.",
    );
  }
  const target = await resolveUploadDestination(
    localPath,
    remoteDestination,
    options,
    dependencies,
  );
  const result = await runPut(localPath, target, options, dependencies);
  return formatPutResult(result);
}

export const uploadCommand = runUploadCommand;
