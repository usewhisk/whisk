import type { WhiskEngine } from "../engine/types.js";
import type { InflightRecord, InflightStore } from "../inflight/types.js";
import type { WhiskConfig } from "../types/config.js";
import { createCloudApi } from "./api.js";
import { createCloudSession } from "./client.js";
import { withWhiskCloud } from "./whisk.js";

declare const __WHISK_CORE_VERSION__: string | undefined;

const SDK_VERSION =
  typeof __WHISK_CORE_VERSION__ === "string"
    ? __WHISK_CORE_VERSION__
    : "0.0.0-dev";

function isDevelopment(): boolean {
  return (
    typeof process !== "undefined" && process.env["NODE_ENV"] !== "production"
  );
}

type CloudLink = NonNullable<InflightRecord["cloud"]>;

/**
 * Turns Whisk Cloud on for an engine built with an app ID. The returned
 * store must be the one the engine writes to: the engine rewrites a record
 * at every step from its own copy, so the store adds the Whisk Cloud link to
 * each write once the report has answered.
 */
export function connectCloud(
  config: WhiskConfig & { appId: string },
  inner: InflightStore,
) {
  const session = createCloudSession({
    appId: config.appId,
    sdkVersion: SDK_VERSION,
    ...(config.cloudUrl && { cloudUrl: config.cloudUrl }),
    ...(config.fetch && { fetch: config.fetch }),
    ...(config.cloudStorage && { storage: config.cloudStorage }),
  });
  const api = createCloudApi({
    session,
    ...(config.cloudUrl && { cloudUrl: config.cloudUrl }),
    ...(config.fetch && { fetch: config.fetch }),
    warn: (message) => {
      if (isDevelopment()) console.warn(message);
    },
  });

  const links = new Map<string, CloudLink>();
  const withLink = (record: InflightRecord): InflightRecord => {
    const link = links.get(record.id);
    return link ? { ...record, cloud: link } : record;
  };
  const store: InflightStore = {
    put: (record) => inner.put(withLink(record)),
    list: () => inner.list(),
    remove: (id) => inner.remove(id),
  };

  const attach = (engine: WhiskEngine) =>
    withWhiskCloud(engine, {
      api,
      failClosed: () => {
        const state = session.state();
        return state.source !== "local" && state.config.screening.failClosed;
      },
      environment: () => {
        const state = session.state();
        return state.source === "local" ? undefined : state.env;
      },
      onReported: (input, reported) => {
        if (input.mintTxHash || links.has(input.clientTransferId)) return;
        links.set(input.clientTransferId, {
          transferId: reported.id,
          recoveryUrl: reported.recoveryUrl,
        });
        void inner.list().then((records) => {
          const record = records.find((r) => r.id === input.clientTransferId);
          return record ? inner.put(withLink(record)) : undefined;
        });
      },
    });

  return { store, attach };
}
