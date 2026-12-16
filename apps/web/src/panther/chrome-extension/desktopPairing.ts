import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";
import * as Schema from "effect/Schema";

export const LOOPBACK_HTTP = "http://127.0.0.1";
const decodeEnvironmentDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

function fetchLocal(url: string) {
  return fetch(url, {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(1_500),
  });
}

export async function findLocalPanther() {
  // A hint for older Desktop builds. T3 Code can be listening on the preceding port.
  const candidates = await Promise.all(
    Array.from({ length: 8 }, async (_, index) => {
      const host = `${LOOPBACK_HTTP}:${3773 + index}`;
      try {
        const manifest = await fetchLocal(`${host}/manifest.webmanifest`);
        if (!manifest.ok || (await manifest.json())?.name !== FORK_APP_NAME) return null;
        const response = await fetchLocal(`${host}/.well-known/t3/environment`);
        if (!response.ok) return null;
        const descriptor = decodeEnvironmentDescriptor(await response.json());
        return { host, environmentId: descriptor.environmentId, label: FORK_APP_NAME };
      } catch {
        return null;
      }
    }),
  );
  const matches = candidates.filter((candidate) => candidate !== null);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
