import { describe, expect, test } from "bun:test";

import { AppConfig, rateLimitPreset } from "../config.ts";
import { runStatus } from "./status.ts";

function makeConfig(overrides: { plan?: "2TB" | null; diagnosticsOnError?: boolean } = {}) {
  const plan = overrides.plan ?? null;
  return new AppConfig({
    pat: "mbx_pat_very_secret_token",
    baseUrl: "https://open-api.mybox.naver.com",
    timeoutMs: 5000,
    credentialsPath: "/tmp/credentials",
    plan,
    rateLimits: rateLimitPreset(plan),
    diagnosticsOnError: overrides.diagnosticsOnError ?? false,
  });
}

function makeStorage(quotaBytes: number, usedBytes: number, maxFileBytes: number) {
  return {
    fileCounts: {
      archive: 0,
      audio: 0,
      document: 0,
      etc: 0,
      executable: 0,
      image: 0,
      total: 0,
      video: 0,
    },
    quotaBytes,
    usedBytes,
    maxFileBytes,
    trashAutoDeleteDays: 30,
  };
}

describe("runStatus", () => {
  test("maps default plan, storage quota, and diagnosticsOnError without leaking PAT", async () => {
    const config = makeConfig();
    const result = await runStatus({
      config,
      client: {
        getStorage: async () => makeStorage(30_000_000_000, 10_000_000_000, 5_000_000_000),
      },
    });

    expect(result).toEqual({
      action: "checked",
      data: {
        authenticated: true,
        plan: null,
        isDefaultPlan: true,
        rateLimits: {
          searchRequestsPerMinute: 10,
          deleteRequestsPerMinute: 60,
          otherRequestsPerMinute: 60,
          downloadUrlsPerDay: 500,
        },
        storage: {
          quotaBytes: 30_000_000_000,
          usedBytes: 10_000_000_000,
          availableBytes: 20_000_000_000,
          maxFileBytes: 5_000_000_000,
        },
        diagnosticsOnError: false,
      },
    });
    expect(JSON.stringify(result)).not.toContain("mbx_pat_very_secret_token");
  });

  test("maps explicit plan and clamps availableBytes at zero when usedBytes exceeds quotaBytes", async () => {
    const config = makeConfig({ plan: "2TB", diagnosticsOnError: true });
    const result = await runStatus({
      config,
      client: {
        getStorage: async () => makeStorage(1_000, 1_500, 500),
      },
    });

    expect(result).toEqual({
      action: "checked",
      data: {
        authenticated: true,
        plan: "2TB",
        isDefaultPlan: false,
        rateLimits: {
          searchRequestsPerMinute: 30,
          deleteRequestsPerMinute: 240,
          otherRequestsPerMinute: 60,
          downloadUrlsPerDay: 2_000,
        },
        storage: {
          quotaBytes: 1_000,
          usedBytes: 1_500,
          availableBytes: 0,
          maxFileBytes: 500,
        },
        diagnosticsOnError: true,
      },
    });
  });
});
