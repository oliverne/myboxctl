import { DomainError } from "../errors.ts";
import { parseRemotePath } from "../remote/path.ts";
import type { RemoteResolver } from "../remote/resolver.ts";
import { childResourcePath, type PublicResource, publicResource } from "./public-resource.ts";

export type ListResourceType = "file" | "folder";
export type ListSortField = "name" | "modified" | "size";

export type ListOptions = {
  type?: ListResourceType;
  sort?: ListSortField;
  reverse?: boolean;
  limit?: number;
};

export type RawListOptions = {
  type?: string;
  sort?: string;
  reverse?: boolean;
  limit?: string | number;
};

export type ListResult = {
  action: "listed";
  data: {
    path: string;
    resources: PublicResource[];
    totalCount: number;
    truncated: boolean;
  };
};

function parsePositiveInteger(value: string | number): number {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value >= 1) {
      return value;
    }
    throw new DomainError(
      "invalid-arguments",
      `Invalid --limit value: ${value}. Expected a positive integer.`,
    );
  }
  if (/^[1-9]\d*$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  throw new DomainError(
    "invalid-arguments",
    `Invalid --limit value: ${value}. Expected a positive integer.`,
  );
}

/** Validate and normalize raw `list` options before resolving remote resources. */
export function parseListOptions(raw: RawListOptions): ListOptions {
  let type: ListResourceType | undefined;
  if (raw.type !== undefined) {
    if (raw.type !== "file" && raw.type !== "folder") {
      throw new DomainError(
        "invalid-arguments",
        `Invalid --type value: ${raw.type}. Expected file or folder.`,
      );
    }
    type = raw.type;
  }

  let sort: ListSortField | undefined;
  if (raw.sort !== undefined) {
    if (raw.sort !== "name" && raw.sort !== "modified" && raw.sort !== "size") {
      throw new DomainError(
        "invalid-arguments",
        `Invalid --sort value: ${raw.sort}. Expected name, modified, or size.`,
      );
    }
    sort = raw.sort;
  }

  const limit = raw.limit === undefined ? undefined : parsePositiveInteger(raw.limit);
  const reverse = raw.reverse === true ? true : undefined;

  return {
    ...(type === undefined ? {} : { type }),
    ...(sort === undefined ? {} : { sort }),
    ...(reverse === undefined ? {} : { reverse }),
    ...(limit === undefined ? {} : { limit }),
  };
}

function compareCodePoint(left: string, right: string): number {
  const leftCodePoints = [...left];
  const rightCodePoints = [...right];
  const length = Math.min(leftCodePoints.length, rightCodePoints.length);
  for (let index = 0; index < length; index += 1) {
    const leftCodePoint = leftCodePoints[index]?.codePointAt(0) ?? 0;
    const rightCodePoint = rightCodePoints[index]?.codePointAt(0) ?? 0;
    if (leftCodePoint !== rightCodePoint) {
      return leftCodePoint - rightCodePoint;
    }
  }
  return leftCodePoints.length - rightCodePoints.length;
}

function parseTimestamp(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareNullableNumbers(
  left: number | null,
  right: number | null,
  reverse: boolean,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const cmp = left - right;
  return reverse ? -cmp : cmp;
}

function compareResources(
  left: PublicResource,
  right: PublicResource,
  sort: ListSortField,
  reverse: boolean,
): number {
  if (left.type !== right.type) {
    return left.type === "folder" ? -1 : 1;
  }

  let primary = 0;
  if (sort === "name") {
    const cmp = compareCodePoint(left.name, right.name);
    primary = reverse ? -cmp : cmp;
  } else if (sort === "modified") {
    primary = compareNullableNumbers(
      parseTimestamp(left.modifiedAt),
      parseTimestamp(right.modifiedAt),
      reverse,
    );
  } else {
    primary = compareNullableNumbers(left.sizeBytes, right.sizeBytes, reverse);
  }

  if (primary !== 0) {
    return primary;
  }

  const nameResult = compareCodePoint(left.name, right.name);
  return nameResult !== 0
    ? nameResult
    : compareCodePoint(left.resourceId ?? "", right.resourceId ?? "");
}

/** Pure deterministic filter, sort, and limit pipeline for `list` results. */
export function applyListOptions(
  resources: readonly PublicResource[],
  options: ListOptions = {},
): { resources: PublicResource[]; totalCount: number; truncated: boolean } {
  const filtered =
    options.type === undefined
      ? [...resources]
      : resources.filter((resource) => resource.type === options.type);
  const totalCount = filtered.length;
  const sort = options.sort ?? "name";
  const reverse = options.reverse === true;

  const sorted = filtered.sort((left, right) => compareResources(left, right, sort, reverse));
  const limited = options.limit === undefined ? sorted : sorted.slice(0, options.limit);

  return {
    resources: limited,
    totalCount,
    truncated: limited.length < totalCount,
  };
}

export async function runList(
  remotePath = "/",
  resolver: RemoteResolver,
  options: ListOptions = {},
): Promise<ListResult> {
  const validated = parseListOptions(options);
  const parsed = parseRemotePath(remotePath);
  const resolution = await resolver.resolveCanonical(parsed);
  if (resolution.kind === "absent") {
    throw new DomainError("not-found", `The remote resource was not found: ${parsed.normalized}.`);
  }

  if (resolution.kind === "found" && resolution.resource.type.toLowerCase() === "file") {
    const detail = await resolver.detail(resolution);
    const transformed = applyListOptions([publicResource(detail, parsed.normalized)], validated);
    return {
      action: "listed",
      data: {
        path: parsed.normalized,
        ...transformed,
      },
    };
  }

  const parentId = resolution.kind === "found" ? resolution.resource.resourceId : undefined;
  const resources = await resolver.listChildren(parsed, parentId);
  const publicResources = resources.map((resource) =>
    publicResource(resource, childResourcePath(parsed.normalized, resource.name)),
  );
  const transformed = applyListOptions(publicResources, validated);

  return {
    action: "listed",
    data: {
      path: parsed.normalized,
      ...transformed,
    },
  };
}

export const list = runList;
