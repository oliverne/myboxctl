import type { AppConfig, MyboxPlan } from "../config.ts";
import type { MyboxClient } from "../mybox/client.ts";

export type StatusDependencies = {
  config: AppConfig;
  client: Pick<MyboxClient, "getStorage">;
};

export type StatusData = {
  authenticated: true;
  plan: MyboxPlan | null;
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

export type StatusResult = {
  action: "checked";
  data: StatusData;
};

/** Check authentication, configured plan rate limits, and storage quota in read-only mode. */
export async function runStatus(dependencies: StatusDependencies): Promise<StatusResult> {
  const storage = await dependencies.client.getStorage();
  const availableBytes = Math.max(0, storage.quotaBytes - storage.usedBytes);
  const { config } = dependencies;
  return {
    action: "checked",
    data: {
      authenticated: true,
      plan: config.plan,
      isDefaultPlan: config.rateLimits.isDefault,
      rateLimits: {
        searchRequestsPerMinute: config.rateLimits.searchRequestsPerMinute,
        deleteRequestsPerMinute: config.rateLimits.deleteRequestsPerMinute,
        otherRequestsPerMinute: config.rateLimits.otherRequestsPerMinute,
        downloadUrlsPerDay: config.rateLimits.downloadUrlsPerDay,
      },
      storage: {
        quotaBytes: storage.quotaBytes,
        usedBytes: storage.usedBytes,
        availableBytes,
        maxFileBytes: storage.maxFileBytes,
      },
      diagnosticsOnError: config.diagnosticsOnError,
    },
  };
}
