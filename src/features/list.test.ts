import { describe, expect, test } from "bun:test";

import { DomainError } from "../errors.ts";
import { applyListOptions, parseListOptions } from "./list.ts";
import type { PublicResource } from "./public-resource.ts";

function makeResource(overrides: Partial<PublicResource> & { name: string }): PublicResource {
  return {
    resourceId: `id-${overrides.name}`,
    path: `/${overrides.name}`,
    type: "file",
    sizeBytes: 100,
    modifiedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseListOptions", () => {
  test("accepts valid type, sort, reverse, and positive integer limit", () => {
    expect(parseListOptions({})).toEqual({});
    expect(
      parseListOptions({
        type: "file",
        sort: "modified",
        reverse: true,
        limit: "20",
      }),
    ).toEqual({
      type: "file",
      sort: "modified",
      reverse: true,
      limit: 20,
    });
    expect(parseListOptions({ type: "folder", sort: "size", limit: 5 })).toEqual({
      type: "folder",
      sort: "size",
      limit: 5,
    });
  });

  test.each([
    { type: "symlink" },
    { type: "FILE" },
    { sort: "created" },
    { sort: "type" },
    { limit: "0" },
    { limit: "-1" },
    { limit: "1.5" },
    { limit: "10abc" },
    { limit: "" },
    { limit: "01" },
    { limit: 0 },
    { limit: -3 },
    { limit: 1.5 },
  ])("rejects invalid option %j with invalid-arguments", (raw) => {
    expect(() => parseListOptions(raw)).toThrow(DomainError);
    try {
      parseListOptions(raw);
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).kind).toBe("invalid-arguments");
    }
  });
});

describe("applyListOptions", () => {
  const sample: PublicResource[] = [
    makeResource({
      resourceId: "f-b",
      name: "beta.txt",
      type: "file",
      sizeBytes: 200,
      modifiedAt: "2026-09-02T00:00:00.000Z",
    }),
    makeResource({
      resourceId: "d-b",
      name: "Docs",
      type: "folder",
      sizeBytes: null,
      modifiedAt: "2026-09-01T00:00:00.000Z",
    }),
    makeResource({
      resourceId: "f-null",
      name: "alpha.txt",
      type: "file",
      sizeBytes: null,
      modifiedAt: null,
    }),
    makeResource({
      resourceId: "d-a",
      name: "Archive",
      type: "folder",
      sizeBytes: null,
      modifiedAt: null,
    }),
    makeResource({
      resourceId: "f-a2",
      name: "gamma.txt",
      type: "file",
      sizeBytes: 50,
      modifiedAt: "2026-09-03T00:00:00.000Z",
    }),
  ];

  test("preserves default folder-first code-point ascending order without mutating input", () => {
    const snapshot = [...sample];
    const result = applyListOptions(sample);

    expect(sample).toEqual(snapshot);
    expect(result.resources.map((item) => item.name)).toEqual([
      "Archive",
      "Docs",
      "alpha.txt",
      "beta.txt",
      "gamma.txt",
    ]);
    expect(result.totalCount).toBe(5);
    expect(result.truncated).toBe(false);
  });

  test("filters by type and handles zero matches", () => {
    const filesOnly = applyListOptions(sample, { type: "file" });
    expect(filesOnly.resources.map((item) => item.name)).toEqual([
      "alpha.txt",
      "beta.txt",
      "gamma.txt",
    ]);
    expect(filesOnly.totalCount).toBe(3);
    expect(filesOnly.truncated).toBe(false);

    const foldersOnly = applyListOptions(sample, { type: "folder" });
    expect(foldersOnly.resources.map((item) => item.name)).toEqual(["Archive", "Docs"]);
    expect(foldersOnly.totalCount).toBe(2);

    const empty = applyListOptions(
      sample.filter((item) => item.type === "folder"),
      { type: "file" },
    );
    expect(empty).toEqual({ resources: [], totalCount: 0, truncated: false });
  });

  test("keeps folder-first and null-last invariants when sorting with and without --reverse", () => {
    const byNameDesc = applyListOptions(sample, { sort: "name", reverse: true });
    expect(byNameDesc.resources.map((item) => item.name)).toEqual([
      "Docs",
      "Archive",
      "gamma.txt",
      "beta.txt",
      "alpha.txt",
    ]);

    const byModifiedAsc = applyListOptions(sample, { sort: "modified" });
    expect(byModifiedAsc.resources.map((item) => item.name)).toEqual([
      "Docs",
      "Archive",
      "beta.txt",
      "gamma.txt",
      "alpha.txt",
    ]);

    const byModifiedDesc = applyListOptions(sample, { sort: "modified", reverse: true });
    expect(byModifiedDesc.resources.map((item) => item.name)).toEqual([
      "Docs",
      "Archive",
      "gamma.txt",
      "beta.txt",
      "alpha.txt",
    ]);

    const bySizeAsc = applyListOptions(sample, { sort: "size" });
    expect(bySizeAsc.resources.map((item) => item.name)).toEqual([
      "Archive",
      "Docs",
      "gamma.txt",
      "beta.txt",
      "alpha.txt",
    ]);

    const bySizeDesc = applyListOptions(sample, { sort: "size", reverse: true });
    expect(bySizeDesc.resources.map((item) => item.name)).toEqual([
      "Archive",
      "Docs",
      "beta.txt",
      "gamma.txt",
      "alpha.txt",
    ]);
  });

  test("breaks ties in ascending name then resourceId order even when --reverse is set", () => {
    const tied: PublicResource[] = [
      makeResource({ resourceId: "id-2", name: "same.txt", sizeBytes: 10 }),
      makeResource({ resourceId: "id-1", name: "same.txt", sizeBytes: 10 }),
      makeResource({ resourceId: "id-0", name: "a.txt", sizeBytes: 10 }),
    ];

    const reversed = applyListOptions(tied, { sort: "size", reverse: true });
    expect(reversed.resources.map((item) => `${item.name}:${item.resourceId}`)).toEqual([
      "a.txt:id-0",
      "same.txt:id-1",
      "same.txt:id-2",
    ]);
  });

  test("computes totalCount before limit and truncated accurately at boundaries", () => {
    const under = applyListOptions(sample, { type: "file", limit: 2 });
    expect(under.resources.map((item) => item.name)).toEqual(["alpha.txt", "beta.txt"]);
    expect(under.totalCount).toBe(3);
    expect(under.truncated).toBe(true);

    const exact = applyListOptions(sample, { type: "file", limit: 3 });
    expect(exact.resources).toHaveLength(3);
    expect(exact.totalCount).toBe(3);
    expect(exact.truncated).toBe(false);

    const over = applyListOptions(sample, { type: "file", limit: 10 });
    expect(over.resources).toHaveLength(3);
    expect(over.totalCount).toBe(3);
    expect(over.truncated).toBe(false);
  });
});
