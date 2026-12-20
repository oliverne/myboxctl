export function isValidTimeZone(value: string): boolean {
  if (value.length === 0 || value.trim() !== value) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function formatBytes(value: number | null): string {
  if (value === null) return "-";
  if (value < 1_024) return `${value} B`;
  if (value < 1_024 * 1_024) return `${(value / 1_024).toFixed(1)} KiB`;
  if (value < 1_024 * 1_024 * 1_024) return `${(value / (1_024 * 1_024)).toFixed(1)} MiB`;
  return `${(value / (1_024 * 1_024 * 1_024)).toFixed(1)} GiB`;
}

export function formatModifiedAt(value: string | null, timeZone?: string): string {
  if (value === null) return "-";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "-";

  const resolvedTimeZone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const canonicalZone = new Intl.DateTimeFormat("en-US", {
    timeZone: resolvedTimeZone,
  }).resolvedOptions().timeZone;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: resolvedTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(new Date(timestamp));

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const tzName = get("timeZoneName");

  let tzLabel = tzName;
  if (canonicalZone === "Asia/Seoul") {
    tzLabel = "KST";
  } else if (canonicalZone === "UTC" || canonicalZone === "Etc/UTC") {
    tzLabel = "UTC";
  }

  return `${year}-${month}-${day} ${hour}:${minute} ${tzLabel}`;
}

export function supportsColor(
  isTTY: boolean,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isTTY && env.TERM !== "dumb" && (env.NO_COLOR === undefined || env.NO_COLOR === "");
}

export function styleFolder(text: string, color: boolean): string {
  return color ? `\u001b[1;36m${text}\u001b[0m` : text;
}

export function styleWarning(text: string, color: boolean): string {
  return color ? `\u001b[33m${text}\u001b[0m` : text;
}

export function styleError(text: string, color: boolean): string {
  return color ? `\u001b[31m${text}\u001b[0m` : text;
}
