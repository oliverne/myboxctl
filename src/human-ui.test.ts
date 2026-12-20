import { describe, expect, test } from "bun:test";

import { DomainError } from "./errors.ts";
import { createEventPresentation, type EventWriter } from "./human-ui.ts";
import type { ObservabilityEventInput } from "./observability.ts";

function capture(isTTY: boolean, columns = 80) {
  let output = "";
  const writer: EventWriter = {
    isTTY,
    columns,
    write(value) {
      output += value;
    },
  };
  return { writer, output: () => output };
}

function retryEvent(): ObservabilityEventInput {
  return {
    type: "event",
    level: "warning",
    event: "http.retry-scheduled",
    data: {
      operation: "resource-detail",
      status: 429,
      attempt: 1,
      waitMs: 60_000,
      delaySource: "fallback",
    },
  };
}

describe("event presentation", () => {
  test("writes warning events as independent JSON Lines", () => {
    const captured = capture(false);
    const presentation = createEventPresentation({
      command: "info",
      json: true,
      verbose: true,
      writer: captured.writer,
    });
    presentation.sink.emit(retryEvent());
    expect(JSON.parse(captured.output())).toMatchObject({
      type: "event",
      event: "http.retry-scheduled",
      command: "info",
    });
  });

  test("suppresses progress events in default JSON mode", () => {
    const captured = capture(false);
    const presentation = createEventPresentation({
      command: "info",
      json: true,
      writer: captured.writer,
    });
    presentation.sink.emit(retryEvent());
    expect(captured.output()).toBe("");
  });

  test("quiet suppresses events but not final human failures", () => {
    const captured = capture(false);
    const presentation = createEventPresentation({
      command: "stat",
      quiet: true,
      writer: captured.writer,
    });
    presentation.sink.emit(retryEvent());
    presentation.writeHumanFailure(new Error("hidden internal detail"));
    expect(captured.output()).toBe("Error: An unexpected internal error occurred.\n");
  });

  test("uses one redraw line for delayed TTY progress and cleans it before failure", () => {
    const captured = capture(true, 42);
    const presentation = createEventPresentation({ command: "upload", writer: captured.writer });
    presentation.sink.emit({
      type: "event",
      level: "info",
      event: "upload.transfer-progress",
      data: {
        transferredBytes: 512,
        totalBytes: 1_024,
        percent: 50,
        offset: 0,
        elapsedMs: 600,
      },
    });
    presentation.writeHumanFailure(new Error("boom"));
    expect(captured.output()).toContain(
      "\r\u001b[2KUpload 50% 512 B/1.0 KiB\n\u001b[31mError:\u001b[0m",
    );
  });

  test("default non-TTY hides info while verbose prints line logs", () => {
    const normal = capture(false);
    const verbose = capture(false);
    const event: ObservabilityEventInput = {
      type: "event",
      level: "info",
      event: "upload.stage-started",
      data: { stage: "reservation" },
    };
    createEventPresentation({ command: "upload", writer: normal.writer }).sink.emit(event);
    createEventPresentation({ command: "upload", verbose: true, writer: verbose.writer }).sink.emit(
      event,
    );
    expect(normal.output()).toBe("");
    expect(verbose.output()).toBe("Upload reservation started.\n");
  });

  test("TERM=dumb never emits cursor control even when stderr reports a TTY", () => {
    const captured = capture(true);
    const presentation = createEventPresentation({
      command: "upload",
      verbose: true,
      writer: captured.writer,
      env: { TERM: "dumb" },
    });
    presentation.sink.emit({
      type: "event",
      level: "info",
      event: "upload.transfer-progress",
      data: {
        transferredBytes: 512,
        totalBytes: 1_024,
        percent: 50,
        offset: 0,
        elapsedMs: 1_000,
      },
    });
    expect(captured.output()).not.toContain("\u001b");
    expect(captured.output()).not.toContain("\r");
    expect(captured.output()).toEndWith("\n");
  });

  test("NO_COLOR output stays free of color escape sequences", () => {
    const captured = capture(false);
    const presentation = createEventPresentation({
      command: "info",
      writer: captured.writer,
      env: { NO_COLOR: "1" },
    });
    presentation.sink.emit(retryEvent());
    expect(captured.output()).not.toContain("\u001b[");
    expect(captured.output()).toContain("Warning: retrying resource-detail");
  });

  test("updates a TTY wait countdown and clears it on completion", () => {
    const captured = capture(true);
    let now = 0;
    let tick: (() => void) | undefined;
    let cleared = false;
    const presentation = createEventPresentation({
      command: "info",
      writer: captured.writer,
      timer: {
        now: () => now,
        setInterval(callback) {
          tick = callback;
          return 1;
        },
        clearInterval() {
          cleared = true;
        },
      },
    });
    presentation.sink.emit({
      type: "event",
      level: "warning",
      event: "rate-limit.wait-started",
      data: { operation: "search", waitMs: 3_000, reason: "quota" },
    });
    now = 1_000;
    tick?.();
    presentation.sink.emit({
      type: "event",
      level: "warning",
      event: "rate-limit.wait-completed",
      data: { operation: "search", waitMs: 3_000, reason: "quota" },
    });
    expect(cleared).toBe(true);
    expect(captured.output()).toContain("Waiting for search: 2s remaining");
    expect(captured.output()).toEndWith("Rate limit wait completed for search.\n");
  });

  test("renders partial transfer details in a human failure", () => {
    const captured = capture(false);
    const presentation = createEventPresentation({ command: "upload", writer: captured.writer });
    presentation.writeHumanFailure(
      new DomainError("api-unavailable", "The transfer stopped.", {
        partialTransfer: {
          direction: "upload",
          remoteRootPath: "/remote/tree",
          localRootPath: "/tmp/tree",
          rootCreated: true,
          filesCompleted: 1,
          foldersCompleted: 2,
          supportingFoldersCreated: 0,
          bytesCompleted: 3,
          mutationMayHaveOccurred: true,
        },
      }),
    );
    expect(captured.output()).toContain(
      "Partial transfer: 1 files, 2 folders, 3 B completed; mutation may have occurred.",
    );
  });

  test("renders download progress bar, speed, and ETA like upload", () => {
    const captured = capture(true, 80);
    const presentation = createEventPresentation({
      command: "download",
      verbose: true,
      writer: captured.writer,
      env: { NO_COLOR: "1" },
    });
    presentation.sink.emit({
      type: "event",
      level: "info",
      event: "download.transfer-progress",
      data: {
        transferredBytes: 1_024 * 1_024,
        totalBytes: 2 * 1_024 * 1_024,
        percent: 50,
        elapsedMs: 1_000,
        relativePath: "report.pdf",
      },
    });
    expect(captured.output()).toContain(
      "Download report.pdf [############------------] 50% 1.0 MiB/2.0 MiB 1.0 MiB/s ETA 1s",
    );
  });

  test("applies ANSI colors only on TTY when NO_COLOR is unset", () => {
    const tty = capture(true);
    const ttyPres = createEventPresentation({
      command: "info",
      writer: tty.writer,
      env: {},
    });
    ttyPres.sink.emit(retryEvent());
    ttyPres.writeHumanFailure(new Error("fail"));
    expect(tty.output()).toContain("\u001b[33mWarning:\u001b[0m");
    expect(tty.output()).toContain("\u001b[31mError:\u001b[0m");

    const noColor = capture(true);
    const noColorPres = createEventPresentation({
      command: "info",
      writer: noColor.writer,
      env: { NO_COLOR: "1" },
    });
    noColorPres.sink.emit(retryEvent());
    noColorPres.writeHumanFailure(new Error("fail"));
    expect(noColor.output()).not.toContain("\u001b[3");
    expect(noColor.output()).not.toContain("\u001b[0m");
    expect(noColor.output()).toContain("Warning: retrying resource-detail");
    expect(noColor.output()).toContain("Error: An unexpected internal error occurred.");
  });
});
