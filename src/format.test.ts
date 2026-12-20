import { describe, expect, test } from "bun:test";

import {
  formatBytes,
  formatModifiedAt,
  isValidTimeZone,
  styleError,
  styleFolder,
  styleWarning,
  supportsColor,
} from "./format.ts";

describe("formatBytes", () => {
  test("formats null and byte units through GiB with a space", () => {
    expect(formatBytes(null)).toBe("-");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1_024)).toBe("1.0 KiB");
    expect(formatBytes(1_024 * 1_024)).toBe("1.0 MiB");
    expect(formatBytes(1_024 * 1_024 * 1_024)).toBe("1.0 GiB");
  });
});

describe("formatModifiedAt", () => {
  test("formats Asia/Seoul as KST and UTC/Etc/UTC as UTC using 24-hour clock", () => {
    expect(formatModifiedAt(null, "Asia/Seoul")).toBe("-");
    expect(formatModifiedAt("not-a-date", "Asia/Seoul")).toBe("-");
    expect(formatModifiedAt("2026-10-15T14:30:00Z", "Asia/Seoul")).toBe("2026-10-15 23:30 KST");
    expect(formatModifiedAt("2026-10-15T15:05:00Z", "Asia/Seoul")).toBe("2026-10-16 00:05 KST");
    expect(formatModifiedAt("2026-10-15T14:30:00Z", "UTC")).toBe("2026-10-15 14:30 UTC");
    expect(formatModifiedAt("2026-10-15T14:30:00Z", "Etc/UTC")).toBe("2026-10-15 14:30 UTC");
  });

  test("preserves short timezone label for other valid IANA zones", () => {
    const formatted = formatModifiedAt("2026-10-15T14:30:00Z", "America/New_York");
    expect(formatted).toMatch(/^2026-10-15 10:30 /);
  });
});

describe("isValidTimeZone", () => {
  test("accepts valid zones and rejects empty, padded, or unknown values", () => {
    expect(isValidTimeZone("Asia/Seoul")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(" Asia/Seoul")).toBe(false);
    expect(isValidTimeZone("Invalid/Zone")).toBe(false);
  });
});

describe("color helpers", () => {
  test("respects TTY, TERM=dumb, and NO_COLOR", () => {
    expect(supportsColor(true, {})).toBe(true);
    expect(supportsColor(true, { NO_COLOR: "" })).toBe(true);
    expect(supportsColor(true, { NO_COLOR: "1" })).toBe(false);
    expect(supportsColor(true, { TERM: "dumb" })).toBe(false);
    expect(supportsColor(false, {})).toBe(false);

    expect(styleFolder("docs/", true)).toBe("\u001b[1;36mdocs/\u001b[0m");
    expect(styleFolder("docs/", false)).toBe("docs/");
    expect(styleWarning("Warning:", true)).toBe("\u001b[33mWarning:\u001b[0m");
    expect(styleError("Error:", true)).toBe("\u001b[31mError:\u001b[0m");
  });
});
