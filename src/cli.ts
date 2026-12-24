#!/usr/bin/env bun

import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Command, CommanderError, Option } from "commander";
import {
  commandFromArgv,
  type DiagnosticBootstrap,
  DiagnosticSession,
  hasJsonFlag,
  parseDiagnosticBootstrap,
  resolveJsonMode,
} from "./diagnostics.ts";
import { DomainError, normalizeError, redactSensitiveText } from "./errors.ts";
import {
  AutomaticDiagnosticBuffer,
  defaultDiagnosticsDirectory,
  persistFailureDiagnosticLog,
} from "./failure-diagnostics.ts";
import { runDelete } from "./features/delete.ts";
import { runDownloadCommand } from "./features/download-command.ts";
import { runInfo } from "./features/info.ts";
import { parseListOptions, runList } from "./features/list.ts";
import { runMkdir } from "./features/mkdir.ts";
import { runMove } from "./features/move.ts";
import { runRename } from "./features/rename.ts";
import { runStatus } from "./features/status.ts";
import { runUploadCommand } from "./features/upload-command.ts";
import {
  formatBytes,
  formatModifiedAt,
  isValidTimeZone,
  styleFolder,
  supportsColor,
} from "./format.ts";
import { createEventPresentation, type EventPresentationOptions } from "./human-ui.ts";
import {
  type CommandAction,
  exitCodeForError,
  type FailureEnvelope,
  failure,
  redactSecrets,
  success,
  writeFailure,
  writeJson,
} from "./output.ts";
import { createRuntime, type Runtime } from "./runtime.ts";
import { VERSION } from "./version.ts";

export type RuntimeFactory = (presentation?: EventPresentationOptions) => Promise<Runtime>;

const defaultRuntimeFactory: RuntimeFactory = (presentation) =>
  createRuntime(presentation === undefined ? {} : { presentation });

type OutputOptions = {
  json?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  diagnosticLog?: string;
};

type ResultObserver = (result: ReturnType<typeof success>) => void;

type UploadCommandOptions = OutputOptions & {
  force?: boolean;
  mkdir?: boolean;
  recursive?: boolean;
  checkpoint?: string;
  resume?: string;
  dryRun?: boolean;
};
type ReadCommandOptions = OutputOptions & { tz?: string };
type ListCommandOptions = ReadCommandOptions & {
  type?: string;
  sort?: string;
  reverse?: boolean;
  limit?: string;
};
type MkdirCommandOptions = OutputOptions & { parents?: boolean };
type DeleteCommandOptions = OutputOptions & { ignoreMissing?: boolean; dryRun?: boolean };
type DownloadCommandOptions = OutputOptions & {
  overwrite?: boolean;
  recursive?: boolean;
  dryRun?: boolean;
};
type RelocationCommandOptions = OutputOptions & { dryRun?: boolean };

function displayValue(value: unknown): string {
  return redactSecrets(String(value));
}

function normalizeModifiedAt(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function renderResourceTable(
  resources: Array<Record<string, unknown>>,
  options: { timeZone?: string; color: boolean },
): string {
  const rows = resources.map((resource) => {
    const type = displayValue(resource.type);
    const size = formatBytes((resource.sizeBytes as number | null) ?? null);
    const modified = formatModifiedAt(
      (resource.modifiedAt as string | null) ?? null,
      options.timeZone,
    );
    const rawName = displayValue(resource.name);
    const isFolder = type.toLowerCase() === "folder";
    const displayName = isFolder && !rawName.endsWith("/") ? `${rawName}/` : rawName;
    const styledName = isFolder ? styleFolder(displayName, options.color) : displayName;
    return { type, size, modified, styledName };
  });
  const modifiedWidth = Math.max(20, ...rows.map((row) => row.modified.length));
  const lines = [
    `${"TYPE".padEnd(6)}  ${"SIZE".padStart(10)}  ${"MODIFIED".padEnd(modifiedWidth)}  NAME`,
  ];
  for (const row of rows) {
    lines.push(
      `${row.type.padEnd(6)}  ${row.size.padStart(10)}  ${row.modified.padEnd(modifiedWidth)}  ${row.styledName}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function writeCommandSuccess(
  command:
    | "list"
    | "info"
    | "mkdir"
    | "upload"
    | "delete"
    | "download"
    | "rename"
    | "move"
    | "status",
  result: { action: CommandAction; data: unknown },
  options: OutputOptions,
  observer?: ResultObserver,
  humanOptions?: { timeZone?: string },
): void {
  const data = normalizeMachineData(command, result.data);
  const envelope = success(command, result.action, data);
  observer?.(envelope);
  if (options.json) {
    writeJson(envelope);
    return;
  }

  const color = supportsColor(process.stdout.isTTY === true);

  if (command === "list") {
    const listData = data as {
      path: string;
      resources: Array<Record<string, unknown>>;
      totalCount?: number;
      truncated?: boolean;
    };
    if (listData.resources.length === 0) {
      process.stdout.write(`No items in ${displayValue(listData.path)}.\n`);
      return;
    }
    const summary =
      listData.truncated === true && typeof listData.totalCount === "number"
        ? `${listData.resources.length} of ${listData.totalCount} items`
        : `${listData.resources.length} ${listData.resources.length === 1 ? "item" : "items"}`;
    process.stdout.write(
      `${renderResourceTable(listData.resources, {
        ...(humanOptions?.timeZone === undefined ? {} : { timeZone: humanOptions.timeZone }),
        color,
      })}\n${summary}\n`,
    );
    return;
  }

  if (command === "info") {
    const resource = (data as { resource: Record<string, unknown> }).resource;
    process.stdout.write(
      `Path:      ${displayValue(resource.path)}\nType:      ${displayValue(resource.type)}\nSize:      ${formatBytes((resource.sizeBytes as number | null) ?? null)}${resource.sizeBytes === null ? "" : ` (${resource.sizeBytes} bytes)`}\nModified:  ${formatModifiedAt((resource.modifiedAt as string | null) ?? null, humanOptions?.timeZone)}\n`,
    );
    return;
  }

  if (command === "status") {
    const statusData = data as {
      authenticated: boolean;
      plan: string | null;
      isDefaultPlan: boolean;
      rateLimits: {
        searchRequestsPerMinute: number;
        deleteRequestsPerMinute: number;
        otherRequestsPerMinute: number;
        downloadUrlsPerDay: number;
      };
      storage: {
        quotaBytes: number;
        usedBytes: number;
        availableBytes: number;
        maxFileBytes: number;
      };
      diagnosticsOnError: boolean;
    };
    const planLabel = statusData.plan ?? "default (unconfigured)";
    process.stdout.write(
      `Authenticated: ${statusData.authenticated ? "yes" : "no"}\n` +
        `Plan:          ${planLabel}\n` +
        `Storage:       ${formatBytes(statusData.storage.usedBytes)} / ${formatBytes(statusData.storage.quotaBytes)} (${formatBytes(statusData.storage.availableBytes)} available)\n` +
        `Max file size: ${formatBytes(statusData.storage.maxFileBytes)}\n` +
        `Rate limits:   search ${statusData.rateLimits.searchRequestsPerMinute}/min, delete ${statusData.rateLimits.deleteRequestsPerMinute}/min, other ${statusData.rateLimits.otherRequestsPerMinute}/min, download ${statusData.rateLimits.downloadUrlsPerDay}/day\n` +
        `Diagnostics:   onError=${statusData.diagnosticsOnError ? "on" : "off"}\n`,
    );
    return;
  }

  if (command === "mkdir") {
    const mkdirData = data as { path: string };
    process.stdout.write(
      result.action === "existing"
        ? `Directory already exists: ${displayValue(mkdirData.path)}\n`
        : `Created ${displayValue(mkdirData.path)}\n`,
    );
    return;
  }

  if (command === "upload") {
    const uploadData = data as {
      type?: string;
      path: string;
      remotePath?: string;
      localPath?: string;
      sizeBytes: number | null;
      filesUploaded?: number;
      foldersCreated?: number;
      bytesUploaded?: number;
      filesSkipped?: number;
      foldersSkipped?: number;
      resumed?: boolean;
      plannedAction?: string;
      filesPlanned?: number;
      foldersPlanned?: number;
      bytesPlanned?: number;
      excludedAppleDoubleFiles?: number;
    };
    if (result.action === "planned") {
      if (uploadData.type === "folder") {
        const excluded = uploadData.excludedAppleDoubleFiles ?? 0;
        const excludedSuffix = excluded > 0 ? `, ${excluded} AppleDouble excluded` : "";
        process.stdout.write(
          `[dry-run] Would upload ${displayValue(uploadData.localPath)} -> ${displayValue(uploadData.remotePath)} (${uploadData.filesPlanned} files, ${uploadData.foldersPlanned} folders, ${formatBytes(uploadData.bytesPlanned ?? 0)}${excludedSuffix})\n`,
        );
        return;
      }
      if (uploadData.plannedAction === "skipped") {
        process.stdout.write(
          `[dry-run] Would skip ${displayValue(uploadData.path)} (already current)\n`,
        );
        return;
      }
      const plannedVerb = uploadData.plannedAction === "overwritten" ? "update" : "upload";
      process.stdout.write(
        `[dry-run] Would ${plannedVerb} ${displayValue(uploadData.path)} (${formatBytes(uploadData.sizeBytes)})\n`,
      );
      return;
    }
    if (uploadData.type === "folder") {
      const skippedSummary =
        uploadData.resumed === true
          ? `; skipped ${uploadData.filesSkipped ?? 0} files, ${uploadData.foldersSkipped ?? 0} folders`
          : "";
      process.stdout.write(
        `Uploaded ${displayValue(uploadData.localPath)} -> ${displayValue(uploadData.remotePath)} (${uploadData.filesUploaded} files, ${uploadData.foldersCreated} folders, ${formatBytes(uploadData.bytesUploaded ?? 0)}${skippedSummary})\n`,
      );
      return;
    }
    let verb = "Uploaded";
    if (result.action === "skipped") {
      verb = "Skipped";
    } else if (result.action === "overwritten") {
      verb = "Updated";
    }
    const suffix =
      result.action === "skipped"
        ? " (already current)"
        : ` (${formatBytes(uploadData.sizeBytes)})`;
    process.stdout.write(`${verb} ${displayValue(uploadData.path)}${suffix}\n`);
    return;
  }

  if (command === "download") {
    const downloadData = data as {
      type?: string;
      remotePath: string;
      localPath: string;
      sizeBytes: number | null;
      filesDownloaded?: number;
      foldersCreated?: number;
      bytesDownloaded?: number;
      filesPlanned?: number;
      foldersPlanned?: number;
      bytesPlanned?: number;
    };
    if (result.action === "planned") {
      if (downloadData.type === "folder") {
        process.stdout.write(
          `[dry-run] Would download ${displayValue(downloadData.remotePath)} -> ${displayValue(downloadData.localPath)} (${downloadData.filesPlanned} files, ${downloadData.foldersPlanned} folders, ${formatBytes(downloadData.bytesPlanned ?? 0)})\n`,
        );
        return;
      }
      process.stdout.write(
        `[dry-run] Would download ${displayValue(downloadData.remotePath)} -> ${displayValue(downloadData.localPath)} (${formatBytes(downloadData.sizeBytes)})\n`,
      );
      return;
    }
    if (downloadData.type === "folder") {
      process.stdout.write(
        `Downloaded ${displayValue(downloadData.remotePath)} -> ${displayValue(downloadData.localPath)} (${downloadData.filesDownloaded} files, ${downloadData.foldersCreated} folders, ${formatBytes(downloadData.bytesDownloaded ?? 0)})\n`,
      );
      return;
    }
    process.stdout.write(
      `Downloaded ${displayValue(downloadData.remotePath)} -> ${displayValue(downloadData.localPath)} (${formatBytes(downloadData.sizeBytes)})\n`,
    );
    return;
  }

  if (command === "rename" || command === "move") {
    const { path, newPath, plannedAction } = data as {
      path: string;
      newPath: string;
      plannedAction?: string;
    };
    if (result.action === "planned") {
      if (plannedAction === "unchanged") {
        const label = command === "rename" ? "Already named" : "Already in destination:";
        process.stdout.write(`[dry-run] ${label} ${displayValue(path)}\n`);
        return;
      }
      const plannedVerb = command === "rename" ? "rename" : "move";
      process.stdout.write(
        `[dry-run] Would ${plannedVerb} ${displayValue(path)} -> ${displayValue(newPath)}\n`,
      );
      return;
    }
    if (result.action === "unchanged") {
      const label = command === "rename" ? "Already named" : "Already in destination:";
      process.stdout.write(`${label} ${displayValue(path)}\n`);
      return;
    }
    const verb = command === "rename" ? "Renamed" : "Moved";
    process.stdout.write(`${verb} ${displayValue(path)} -> ${displayValue(newPath)}\n`);
    return;
  }

  const deleteData = data as {
    path: string;
    type: "file" | "folder" | null;
    plannedAction?: string;
  };
  if (result.action === "planned") {
    if (deleteData.plannedAction === "already-absent") {
      process.stdout.write(`[dry-run] Already absent: ${displayValue(deleteData.path)}\n`);
      return;
    }
    const targetLabel = deleteData.type === "folder" ? "move folder to trash:" : "delete";
    process.stdout.write(`[dry-run] Would ${targetLabel} ${displayValue(deleteData.path)}\n`);
    return;
  }
  if (result.action === "already-absent") {
    process.stdout.write(`Already absent: ${displayValue(deleteData.path)}\n`);
    return;
  }
  const label = deleteData.type === "folder" ? "Folder moved to trash" : "Deleted";
  process.stdout.write(`${label} ${displayValue(deleteData.path)}\n`);
}

/**
 * Machine-readable `--json` data for one command. Commands whose data already has the right shape
 * pass it through unchanged, so only upload/download/delete are normalized here.
 */
type MachineData = Record<string, unknown>;

function normalizeMachineData(command: string, value: unknown): MachineData {
  if (command === "upload") {
    const data = value as {
      type?: "folder";
      remotePath?: string;
      localPath?: string;
      filesUploaded?: number;
      foldersCreated?: number;
      bytesUploaded?: number;
      path: string;
      resourceId?: string | null;
      size?: number;
      sizeBytes?: number | null;
      modifiedAt?: string | null;
      reason?: string;
      dryRun?: true;
      plannedAction?: string;
    };
    if (data.type === "folder") return data;
    return {
      path: data.path,
      resourceId: data.resourceId ?? null,
      sizeBytes: data.sizeBytes ?? data.size ?? null,
      modifiedAt: normalizeModifiedAt(data.modifiedAt),
      ...(data.reason === undefined ? {} : { reason: data.reason }),
      ...(data.dryRun === undefined ? {} : { dryRun: data.dryRun }),
      ...(data.plannedAction === undefined ? {} : { plannedAction: data.plannedAction }),
    };
  }
  if (command === "download") {
    const data = value as {
      type?: "folder";
      filesDownloaded?: number;
      foldersCreated?: number;
      bytesDownloaded?: number;
      remotePath: string;
      localPath: string;
      resourceId?: string | null;
      size?: number;
      sizeBytes?: number | null;
      modifiedAt?: string | null;
      dryRun?: true;
      plannedAction?: string;
    };
    if (data.type === "folder") return data;
    return {
      remotePath: data.remotePath,
      localPath: data.localPath,
      resourceId: data.resourceId ?? null,
      sizeBytes: data.sizeBytes ?? data.size ?? null,
      modifiedAt: normalizeModifiedAt(data.modifiedAt),
      ...(data.dryRun === undefined ? {} : { dryRun: data.dryRun }),
      ...(data.plannedAction === undefined ? {} : { plannedAction: data.plannedAction }),
    };
  }
  if (command === "delete") {
    const data = value as {
      path: string;
      resourceId?: string | null;
      type?: string | null;
      dryRun?: true;
      plannedAction?: string;
    };
    let type: "file" | "folder" | null;
    if (data.type?.toLowerCase() === "folder") {
      type = "folder";
    } else if (data.type === undefined || data.type === null) {
      type = null;
    } else {
      type = "file";
    }
    return {
      path: data.path,
      resourceId: data.resourceId ?? null,
      type,
      ...(data.dryRun === undefined ? {} : { dryRun: data.dryRun }),
      ...(data.plannedAction === undefined ? {} : { plannedAction: data.plannedAction }),
    };
  }
  return value as MachineData;
}

function addPresentationOptions(command: Command): Command {
  return command
    .option("--json", "Print one machine-readable JSON envelope")
    .addOption(new Option("--verbose", "Print detailed progress events"))
    .addOption(new Option("--quiet", "Suppress progress events"))
    .option("--diagnostic-log <file>", "Write an exclusive diagnostic JSONL log");
}

function addContractHelp(command: Command, text: string): Command {
  return command.addHelpText("after", `\n${text.trim()}\n`);
}

function mergedOptions<T extends OutputOptions & { tz?: string }>(
  program: Command,
  options: T,
  env: Record<string, string | undefined> = process.env,
): T {
  const root = program.opts<OutputOptions>();
  const cliJson = options.json ?? root.json;
  const json = resolveJsonMode(cliJson === true ? ["node", "myboxctl", "--json"] : [], env);
  const merged = {
    ...(json ? { json: true } : {}),
    ...(root.verbose === undefined && options.verbose === undefined
      ? {}
      : { verbose: options.verbose ?? root.verbose }),
    ...(root.quiet === undefined && options.quiet === undefined
      ? {}
      : { quiet: options.quiet ?? root.quiet }),
    ...(options.tz === undefined ? {} : { tz: options.tz }),
  } as T;
  if (merged.verbose && merged.quiet) {
    throw new DomainError(
      "invalid-arguments",
      "The --verbose and --quiet options cannot be combined.",
    );
  }
  if (merged.tz !== undefined && !isValidTimeZone(merged.tz)) {
    throw new DomainError("invalid-arguments", `Invalid timezone: ${merged.tz}.`, {
      code: "CONFIG_INVALID",
    });
  }
  return merged;
}

function runtimeForCommand(
  runtimeFactory: RuntimeFactory,
  command: string,
  options: OutputOptions,
  diagnosticSink?: import("./observability.ts").EventSink,
): Promise<Runtime> {
  return runtimeFactory({
    command,
    ...options,
    ...(diagnosticSink === undefined ? {} : { additionalSink: diagnosticSink }),
  });
}

function commandDependencies(runtime: Runtime) {
  return {
    client: runtime.client,
    resolver: runtime.resolver,
    uploader: runtime.uploader,
    downloader: runtime.downloader,
    timeoutMs: runtime.config.timeoutMs,
    eventSink: runtime.events.sink,
    downloadQuota: {
      plan: runtime.config.plan,
      isDefault: runtime.config.rateLimits.isDefault,
      dailyLimit: runtime.config.rateLimits.downloadUrlsPerDay,
    },
  };
}

export function createProgram(
  runtimeFactory: RuntimeFactory = defaultRuntimeFactory,
  observer?: ResultObserver,
  diagnosticSink?: import("./observability.ts").EventSink,
  env: Record<string, string | undefined> = process.env,
): Command {
  const program = new Command()
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .name("myboxctl")
    .description("Agent-friendly CLI for NAVER MYBOX file operations")
    .version(VERSION);
  addPresentationOptions(program);
  addContractHelp(
    program,
    `Remote paths are absolute and start with /. Use --json for one versioned JSON result on stdout.\nExamples:\n  myboxctl list\n  myboxctl info /reports/report.pdf --json`,
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("list")
        .alias("ls")
        .description("List a file or directory (default: /)")
        .argument("[remote-path]", "Absolute remote path", "/")
        .option("--tz <timezone>", "Timezone for human-readable timestamps (IANA name or UTC)")
        .option("--type <type>", "Filter by resource type (file or folder)")
        .option("--sort <field>", "Sort within groups by name, modified, or size")
        .option("--reverse", "Reverse primary sort order within each group")
        .option("--limit <n>", "Maximum number of items to return")
        .action(async (remotePath: string, options: ListCommandOptions) => {
          const effective = mergedOptions(program, options, env);
          const listOptions = parseListOptions(options);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "list",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runList(remotePath, runtime.resolver, listOptions);
            runtime.events.finish();
            const timeZone = effective.tz ?? runtime.config.timezone ?? undefined;
            writeCommandSuccess(
              "list",
              result,
              effective,
              observer,
              timeZone === undefined ? undefined : { timeZone },
            );
          } finally {
            runtime.events.finish();
          }
        }),
      "Lists direct children, or one row when the path is a file. Missing paths fail with exit 4.\nSupports --type, --sort, --reverse, and --limit; JSON data includes totalCount and truncated.\nThe default path is /. Alias: ls.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("info")
        .description("Show file or folder information")
        .argument("<remote-path>", "Absolute remote path")
        .option("--tz <timezone>", "Timezone for human-readable timestamps (IANA name or UTC)")
        .action(async (remotePath: string, options: ReadCommandOptions) => {
          const effective = mergedOptions(program, options, env);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "info",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runInfo(remotePath, runtime.resolver);
            runtime.events.finish();
            const timeZone = effective.tz ?? runtime.config.timezone ?? undefined;
            writeCommandSuccess(
              "info",
              result,
              effective,
              observer,
              timeZone === undefined ? undefined : { timeZone },
            );
          } finally {
            runtime.events.finish();
          }
        }),
      "Shows a file or folder. Missing paths fail with exit 4.\nRemote paths must start with /.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("mkdir")
        .description("Create a remote directory")
        .argument("<remote-directory>", "Absolute remote directory path")
        .option("-p, --parents", "Create missing parent directories and succeed if existing")
        .action(async (remotePath: string, options: MkdirCommandOptions) => {
          const effective = mergedOptions(program, options, env);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "mkdir",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runMkdir(
              remotePath,
              options.parents === undefined ? {} : { parents: options.parents },
              runtime.resolver,
            );
            runtime.events.finish();
            writeCommandSuccess("mkdir", result, effective, observer);
          } finally {
            runtime.events.finish();
          }
        }),
      "Without -p, only one directory is created and its parent must exist.\nWith -p/--parents, missing parents are created and an existing target succeeds.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("upload")
        .description("Upload a file, stdin stream (-), or recursive folder tree")
        .argument("<local-path>", "Local regular file, directory, or - for stdin")
        .argument("[remote-destination]", "Remote file or directory destination (default: /)")
        .option("--force", "Overwrite regardless of file metadata")
        .option("--mkdir", "Create a missing remote directory destination or parent")
        .option("--recursive", "Upload a local directory recursively")
        .option("--checkpoint <file>", "Create this exclusive recursive upload checkpoint")
        .option("--resume <file>", "Resume a recursive upload from an existing checkpoint")
        .option("--dry-run", "Validate and preview the planned action without making changes")
        .action(
          async (
            localPath: string,
            remoteDestination: string | undefined,
            options: UploadCommandOptions,
          ) => {
            const effective = mergedOptions(program, options, env);
            const runtime = await runtimeForCommand(
              runtimeFactory,
              "upload",
              effective,
              diagnosticSink,
            );
            const interrupt = new AbortController();
            const onInterrupt = () => interrupt.abort();
            process.once("SIGINT", onInterrupt);
            try {
              const result = await runUploadCommand(
                localPath,
                remoteDestination,
                {
                  ...(options.force === undefined ? {} : { force: options.force }),
                  ...(options.mkdir === undefined ? {} : { mkdir: options.mkdir }),
                  ...(options.recursive === undefined ? {} : { recursive: options.recursive }),
                  ...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
                  ...(options.resume === undefined ? {} : { resume: options.resume }),
                  ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
                },
                { ...commandDependencies(runtime), signal: interrupt.signal },
              );
              runtime.events.finish();
              writeCommandSuccess("upload", result, effective, observer);
            } finally {
              process.removeListener("SIGINT", onInterrupt);
              runtime.events.finish();
            }
          },
        ),
      "Destination defaults to / and uses the local basename. An existing directory also gets the basename.\nA trailing / means directory intent; a missing intended directory needs --mkdir.\nUse - as <local-path> with an exact <remote-file> destination (non-TTY, without --recursive) to upload from stdin.\nMetadata (size + modified time) is compared: matching files are skipped, newer remote files conflict, and --force overrides.\n--checkpoint creates an exclusive JSON resume checkpoint; --resume continues it after verifying local and remote state, and only checkpoint-owned entries are skipped.\nUse --json for one result envelope or --json --verbose for JSON Lines progress on stderr.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("download")
        .description("Download a file or recursive folder tree")
        .argument("<remote-path>", "Absolute remote file or folder path")
        .argument("[local-destination]", "Local file or directory destination")
        .option("--overwrite", "Atomically replace an existing regular local file")
        .option("--recursive", "Download a remote folder recursively")
        .option("--dry-run", "Validate and preview the planned action without making changes")
        .action(
          async (
            remotePath: string,
            localDestination: string | undefined,
            options: DownloadCommandOptions,
          ) => {
            const effective = mergedOptions(program, options, env);
            const runtime = await runtimeForCommand(
              runtimeFactory,
              "download",
              effective,
              diagnosticSink,
            );
            const interrupt = new AbortController();
            const onInterrupt = () => interrupt.abort();
            process.once("SIGINT", onInterrupt);
            try {
              const result = await runDownloadCommand(
                remotePath,
                localDestination,
                {
                  ...(options.overwrite === undefined ? {} : { overwrite: options.overwrite }),
                  ...(options.recursive === undefined ? {} : { recursive: options.recursive }),
                  ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
                },
                { ...commandDependencies(runtime), signal: interrupt.signal },
              );
              runtime.events.finish();
              writeCommandSuccess("download", result, effective, observer);
            } finally {
              process.removeListener("SIGINT", onInterrupt);
              runtime.events.finish();
            }
          },
        ),
      "Destination defaults to ./<remote-basename>. An existing local directory gets the basename.\nA missing destination with trailing / fails; local parent directories are not created.\nExisting regular files require --overwrite.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("delete")
        .description("Move a file or folder to MYBOX trash")
        .argument("<remote-path>", "Absolute remote path")
        .option("--ignore-missing", "Succeed when the remote path is already absent")
        .option("--dry-run", "Validate and preview the planned action without making changes")
        .action(async (remotePath: string, options: DeleteCommandOptions) => {
          const effective = mergedOptions(program, options, env);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "delete",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runDelete(
              remotePath,
              {
                ...(options.ignoreMissing === undefined
                  ? {}
                  : { ignoreMissing: options.ignoreMissing }),
                ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
              },
              { client: runtime.client, resolver: runtime.resolver },
            );
            runtime.events.finish();
            writeCommandSuccess("delete", result, effective, observer);
          } finally {
            runtime.events.finish();
          }
        }),
      "Folders and their contents move together to MYBOX trash. Missing paths fail with exit 4 unless --ignore-missing is used.\nThe root path / cannot be deleted.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("rename")
        .description("Rename a remote file or folder in place")
        .argument("<remote-path>", "Absolute remote path")
        .argument("<new-name>", "New single path component")
        .option("--dry-run", "Validate and preview the planned action without making changes")
        .action(async (remotePath: string, newName: string, options: RelocationCommandOptions) => {
          const effective = mergedOptions(program, options, env);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "rename",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runRename(
              remotePath,
              newName,
              {
                client: runtime.client,
                resolver: runtime.resolver,
              },
              options.dryRun === undefined ? {} : { dryRun: options.dryRun },
            );
            runtime.events.finish();
            writeCommandSuccess("rename", result, effective, observer);
          } finally {
            runtime.events.finish();
          }
        }),
      "Renames one resource inside its current parent and keeps the resource ID.\nThe new name must be a single component: no '/', '.', '..', control characters or non-portable characters.\nA different sibling with the same name fails with exit 5 before any mutation.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("move")
        .description("Move a remote file or folder into an existing directory")
        .argument("<remote-path>", "Absolute remote path")
        .argument("<destination-directory>", "Existing absolute remote directory, or /")
        .option("--dry-run", "Validate and preview the planned action without making changes")
        .action(
          async (
            remotePath: string,
            destinationDirectory: string,
            options: RelocationCommandOptions,
          ) => {
            const effective = mergedOptions(program, options, env);
            const runtime = await runtimeForCommand(
              runtimeFactory,
              "move",
              effective,
              diagnosticSink,
            );
            try {
              const result = await runMove(
                remotePath,
                destinationDirectory,
                {
                  client: runtime.client,
                  resolver: runtime.resolver,
                },
                options.dryRun === undefined ? {} : { dryRun: options.dryRun },
              );
              runtime.events.finish();
              writeCommandSuccess("move", result, effective, observer);
            } finally {
              runtime.events.finish();
            }
          },
        ),
      "Moves one resource without renaming it and keeps the resource ID.\nThe destination must already exist; moving to / is allowed. A folder cannot move into itself or its descendant.\nA same-name resource in the destination fails with exit 5 before any mutation.",
    ),
  );

  addPresentationOptions(
    addContractHelp(
      program
        .command("status")
        .description("Check authentication, plan limits, and storage quota")
        .action(async (options: OutputOptions) => {
          const effective = mergedOptions(program, options, env);
          const runtime = await runtimeForCommand(
            runtimeFactory,
            "status",
            effective,
            diagnosticSink,
          );
          try {
            const result = await runStatus({ config: runtime.config, client: runtime.client });
            runtime.events.finish();
            writeCommandSuccess("status", result, effective, observer);
          } finally {
            runtime.events.finish();
          }
        }),
      "Verifies PAT authentication via GET /v1/drive/storage without exposing credentials and reports active plan rate limits and storage quota.",
    ),
  );

  return program;
}

const NON_RESUMABLE_CHECKPOINT_CODES = new Set([
  "CHECKPOINT_EXISTS",
  "CHECKPOINT_LOCKED",
  "CHECKPOINT_COMPLETED",
  "CHECKPOINT_INVALID",
  "CHECKPOINT_UNREADABLE",
  "RESUME_LOCAL_MISMATCH",
  "RESUME_ROOT_MISMATCH",
  "RESUME_REMOTE_MISMATCH",
  "RESUME_REMOTE_UNEXPECTED",
  "RESUME_ROOT_MISSING",
]);

function optionValue(argv: readonly string[], name: string): string | undefined {
  for (let index = 2; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    if (argument === name) {
      const value = argv[index + 1];
      return value === undefined || value.length === 0 ? undefined : value;
    }
    if (argument.startsWith(`${name}=`)) {
      const value = argument.slice(name.length + 1);
      return value.length === 0 ? undefined : value;
    }
  }
  return undefined;
}

/** Existing checkpoint file referenced by the failing upload, when one is on disk. */
async function existingCheckpointPath(argv: readonly string[]): Promise<string | undefined> {
  const candidate = optionValue(argv, "--checkpoint") ?? optionValue(argv, "--resume");
  if (candidate === undefined) return undefined;
  try {
    const stats = await lstat(candidate);
    return stats.isFile() && !stats.isSymbolicLink() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export async function runCli(
  argv: readonly string[] = process.argv,
  runtimeFactory: RuntimeFactory = defaultRuntimeFactory,
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  let bootstrap: DiagnosticBootstrap;
  try {
    bootstrap = parseDiagnosticBootstrap(argv, env);
  } catch (error) {
    const command = commandFromArgv(argv);
    let json = hasJsonFlag(argv);
    if (!json) {
      try {
        json = resolveJsonMode(argv, env);
      } catch {
        json = false;
      }
    }
    if (json) writeFailure(command, error);
    else createEventPresentation({ command, json: false }).writeHumanFailure(error);
    return exitCodeForError(error);
  }
  const json = bootstrap.options.json === true;
  let diagnostics: DiagnosticSession | undefined;
  try {
    diagnostics = DiagnosticSession.open(bootstrap);
  } catch (error) {
    if (json) writeFailure(bootstrap.command, error);
    else
      createEventPresentation({ command: bootstrap.command, json: false }).writeHumanFailure(error);
    return exitCodeForError(error);
  }
  const automatic =
    bootstrap.path === undefined && !bootstrap.skip
      ? new AutomaticDiagnosticBuffer({
          command: bootstrap.command,
          json,
          options: bootstrap.options,
        })
      : undefined;
  let diagnosticsOnError = false;
  const capturingFactory: RuntimeFactory = async (presentation) => {
    const runtime = await runtimeFactory(presentation);
    diagnosticsOnError = runtime.config.diagnosticsOnError;
    return runtime;
  };
  const program = createProgram(
    capturingFactory,
    (result) => {
      diagnostics?.complete(0, result);
      automatic?.discard();
    },
    diagnostics?.sink ?? automatic?.sink,
    env,
  );
  if (argv.length === 2) {
    program.outputHelp();
    return 0;
  }

  try {
    await program.parseAsync([...argv]);
    return 0;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) {
      return 0;
    }

    const command = bootstrap.command;
    const cliError =
      error instanceof CommanderError
        ? new DomainError("invalid-arguments", error.message.replace(/^error:\s*/, ""))
        : error;
    const exitCode = exitCodeForError(cliError);
    const cause = cliError instanceof Error ? (cliError.cause ?? cliError) : cliError;
    const baseResult = failure(command, cliError);
    diagnostics?.complete(exitCode, baseResult, cause);
    let result: FailureEnvelope & {
      diagnosticLogPath?: string;
      resumeCheckpointPath?: string;
    } = baseResult;
    if (automatic !== undefined && diagnosticsOnError) {
      const path = persistFailureDiagnosticLog(
        automatic.failureRecords(exitCode, baseResult, cause),
        {
          directory: defaultDiagnosticsDirectory(env),
          command,
          json,
        },
      );
      if (path !== undefined) result = { ...baseResult, diagnosticLogPath: path };
    }
    if (command === "upload") {
      const resumeCheckpointPath = await existingCheckpointPath(argv);
      if (resumeCheckpointPath !== undefined) {
        result = { ...result, resumeCheckpointPath };
      }
    }
    if (json) {
      writeJson(result);
    } else {
      createEventPresentation({
        command,
        json: false,
        quiet: argv.includes("--quiet"),
        verbose: argv.includes("--verbose"),
      }).writeHumanFailure(cliError);
      if (result.diagnosticLogPath !== undefined) {
        process.stderr.write(`Diagnostic log: ${redactSensitiveText(result.diagnosticLogPath)}\n`);
      }
      if (result.resumeCheckpointPath !== undefined) {
        const errorCode = normalizeError(cliError).code;
        if (errorCode === undefined || !NON_RESUMABLE_CHECKPOINT_CODES.has(errorCode)) {
          const safeCheckpoint = redactSensitiveText(result.resumeCheckpointPath);
          process.stderr.write(`Checkpoint: ${safeCheckpoint}\n`);
          if (errorCode === "RESUME_UNCERTAIN") {
            process.stderr.write(
              "Remote state is uncertain; inspect the remote path manually before resuming.\n",
            );
          } else {
            process.stderr.write(`Resume with: --resume ${safeCheckpoint}\n`);
          }
        }
      }
    }
    return exitCode;
  }
}

const entryPath = process.argv[1];
if (entryPath !== undefined && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  process.exitCode = await runCli();
}
