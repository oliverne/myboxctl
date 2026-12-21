import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";

import { DomainError } from "../errors.ts";
import { parseRemotePath } from "../remote/path.ts";
import type { FoundResolution, RemoteResolver } from "../remote/resolver.ts";
import { type DownloadDependencies, resolveDownloadFile, runDownload } from "./download.ts";
import { type RecursiveDownloadResult, runRecursiveDownload } from "./recursive-download.ts";

export type DownloadCommandOptions = { overwrite?: boolean; recursive?: boolean; dryRun?: boolean };

export type DownloadCommandResult =
  | {
      action: "downloaded";
      data: {
        remotePath: string;
        localPath: string;
        resourceId: string;
        modifiedAt: string;
        sizeBytes: number;
      };
    }
  | {
      action: "planned";
      data: {
        remotePath: string;
        localPath: string;
        resourceId: string;
        modifiedAt: string;
        sizeBytes: number;
        dryRun: true;
        plannedAction: "downloaded";
      };
    }
  | RecursiveDownloadResult;

function remoteBaseName(
  remotePath: string,
  resolver: RemoteResolver,
  resolved?: FoundResolution,
): Promise<string> {
  return (async () => {
    const parsed = parseRemotePath(remotePath);
    if (parsed.kind === "root") {
      throw new DomainError(
        "invalid-arguments",
        "The remote root cannot be downloaded as a file.",
        { code: "ROOT_OPERATION_FORBIDDEN" },
      );
    }
    const resolution = await resolveDownloadFile(remotePath, resolver, resolved);
    const name = basename(resolution.resource.name.replaceAll("\\", "/"));
    if (name.length === 0 || name === "." || name === "..") {
      throw new DomainError("api-unavailable", "MYBOX returned an invalid remote file name.");
    }
    return name;
  })();
}

async function isExistingDirectory(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch (error) {
    const errnoCode = (error as NodeJS.ErrnoException | undefined)?.code;
    if (errnoCode === "ENOENT") {
      return false;
    }
    if (errnoCode === "ENOTDIR") {
      throw new DomainError("local-file", "The local download parent is not a real directory.", {
        cause: error,
        code: "DESTINATION_NOT_DIRECTORY",
      });
    }
    throw new DomainError("local-file", "The local download destination could not be inspected.", {
      cause: error,
    });
  }
}

export async function resolveDownloadDestination(
  remotePath: string,
  localDestination: string | undefined,
  resolver: RemoteResolver,
  resolved?: FoundResolution,
): Promise<string> {
  const name = await remoteBaseName(remotePath, resolver, resolved);
  if (localDestination === undefined) {
    return `./${name}`;
  }

  if (localDestination === ".") {
    return `./${name}`;
  }

  const directoryIntent = localDestination.endsWith("/") || localDestination.endsWith("\\");
  if (await isExistingDirectory(localDestination)) {
    const joined = join(localDestination, name);
    return localDestination.startsWith("./") && !joined.startsWith("./") ? `./${joined}` : joined;
  }
  if (directoryIntent) {
    throw new DomainError(
      "local-file",
      `The local download directory does not exist: ${localDestination}.`,
      { code: "DESTINATION_DIR_MISSING" },
    );
  }
  return localDestination;
}

export async function runDownloadCommand(
  remotePath: string,
  localDestination: string | undefined,
  options: DownloadCommandOptions,
  dependencies: DownloadDependencies,
): Promise<DownloadCommandResult> {
  const parsed = parseRemotePath(remotePath);
  if (parsed.kind === "root")
    throw new DomainError("invalid-arguments", "The MYBOX root cannot be downloaded recursively.", {
      code: "ROOT_OPERATION_FORBIDDEN",
    });
  const initial = await dependencies.resolver.resolveCanonical(parsed);
  if (initial.kind === "absent")
    throw new DomainError("not-found", `The remote path was not found: ${parsed.normalized}.`);
  if (initial.kind === "root")
    throw new DomainError("unexpected", "The remote download resolution was invalid.");
  if (initial.resource.type.toLowerCase() === "folder") {
    if (!options.recursive)
      throw new DomainError(
        "conflict",
        `The remote download path is a folder; use --recursive: ${parsed.normalized}.`,
        { code: "RECURSIVE_REQUIRED" },
      );
    if (options.overwrite)
      throw new DomainError(
        "invalid-arguments",
        "--overwrite cannot be used for recursive folder download.",
      );
    return runRecursiveDownload(
      remotePath,
      localDestination,
      dependencies,
      initial,
      options.dryRun === undefined ? {} : { dryRun: options.dryRun },
    );
  }
  const resolved = await resolveDownloadFile(remotePath, dependencies.resolver, initial);
  const target = await resolveDownloadDestination(
    remotePath,
    localDestination,
    dependencies.resolver,
    resolved,
  );
  const result = await runDownload(remotePath, target, options, dependencies, resolved);
  if (result.action === "planned") {
    return {
      action: "planned",
      data: {
        remotePath: result.data.remotePath,
        localPath: result.data.localPath,
        resourceId: result.data.resourceId,
        modifiedAt: result.data.modifiedAt,
        sizeBytes: result.data.size,
        dryRun: true,
        plannedAction: result.data.plannedAction,
      },
    };
  }
  return {
    action: result.action,
    data: {
      remotePath: result.data.remotePath,
      localPath: result.data.localPath,
      resourceId: result.data.resourceId,
      modifiedAt: result.data.modifiedAt,
      sizeBytes: result.data.size,
    },
  };
}

export const downloadCommand = runDownloadCommand;
