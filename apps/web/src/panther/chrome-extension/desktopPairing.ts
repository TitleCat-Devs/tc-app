import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import {
  CHROME_PAIRING_TIMEOUT_MS,
  chromePairingCallbackPath,
  openChromePairingResult,
  type ChromePairingRequest,
} from "@t3tools/shared/panther/chromePairing";
import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";
import * as Schema from "effect/Schema";

export const LOOPBACK_HTTP = "http://127.0.0.1";
const DESKTOP_START_TIMEOUT_MS = 20_000;
const decodeEnvironmentDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

export function isChromePairingHost(host: string) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(host) && URL.canParse(host);
}

function fetchLocal(url: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(1_500);
  return fetch(url, {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

export async function awaitDesktopPairing(request: ChromePairingRequest, signal: AbortSignal) {
  const deadline = Date.now() + CHROME_PAIRING_TIMEOUT_MS;
  let startDeadline = Date.now() + DESKTOP_START_TIMEOUT_MS;
  const url = `${LOOPBACK_HTTP}:${request.port}${chromePairingCallbackPath(request)}`;
  while (!signal.aborted && Date.now() < Math.min(deadline, startDeadline)) {
    const response = await fetchLocal(url, signal).catch(() => null);
    if (response?.status === 204) startDeadline = deadline;
    if (
      response?.status === 200 &&
      response.headers.get("content-type") === "application/octet-stream" &&
      Number(response.headers.get("content-length")) > 0 &&
      Number(response.headers.get("content-length")) <= 4_096
    ) {
      return await openChromePairingResult(request, await response.arrayBuffer());
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  return null;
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
