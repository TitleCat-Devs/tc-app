import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { FORK_DEV_URL_SCHEME, FORK_URL_SCHEME } from "../forkBrand.ts";

const CHROME_PAIRING_PATH = "/chrome-connect";
const MIN_CALLBACK_PORT = 49_152;
export const CHROME_PAIRING_TIMEOUT_MS = 120_000;

export interface ChromePairingRequest {
  readonly port: number;
  readonly key: string;
  readonly requestId: string;
}

const ChromePairingResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("approved"),
    host: Schema.String,
    environmentId: EnvironmentId,
    credential: Schema.String,
  }),
  Schema.Struct({ status: Schema.Literals(["declined", "unavailable"]) }),
]);
export type ChromePairingResult = typeof ChromePairingResult.Type;
const decodeChromePairingResult = Schema.decodeUnknownSync(ChromePairingResult);

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newChromePairingRequest(): ChromePairingRequest {
  const [offset = 0] = crypto.getRandomValues(new Uint16Array(1));
  return {
    port: MIN_CALLBACK_PORT + (offset % 16_384),
    key: hex(crypto.getRandomValues(new Uint8Array(32))),
    requestId: hex(crypto.getRandomValues(new Uint8Array(16))),
  };
}

export function chromePairingLink(request: ChromePairingRequest) {
  const url = new URL(`${FORK_URL_SCHEME}://app${CHROME_PAIRING_PATH}`);
  url.searchParams.set("port", String(request.port));
  url.searchParams.set("key", request.key);
  url.searchParams.set("requestId", request.requestId);
  return url.href;
}

export function readChromePairingLink(
  value: string,
  development: boolean,
): ChromePairingRequest | null {
  const scheme = development ? FORK_DEV_URL_SCHEME : FORK_URL_SCHEME;
  const prefix = `${scheme}://app${CHROME_PAIRING_PATH}?`;
  if (!value.startsWith(prefix) || value.length > 200) return null;
  const url = new URL(value);
  const rawPort = url.searchParams.get("port") ?? "";
  const port = Number(rawPort);
  const key = url.searchParams.get("key") ?? "";
  const requestId = url.searchParams.get("requestId") ?? "";
  if (
    url.hash ||
    url.searchParams.size !== 3 ||
    !/^\d{5}$/.test(rawPort) ||
    port < MIN_CALLBACK_PORT ||
    port > 65_535 ||
    !/^[0-9a-f]{64}$/.test(key) ||
    !/^[0-9a-f]{32}$/.test(requestId)
  ) {
    return null;
  }
  return { port, key, requestId };
}

export function chromePairingCallbackPath(request: ChromePairingRequest) {
  return `${CHROME_PAIRING_PATH}/${request.requestId}`;
}

export function chromePairingVerificationCode(request: ChromePairingRequest) {
  return request.requestId.slice(0, 6).toUpperCase();
}

function callbackKey(request: ChromePairingRequest) {
  const bytes = Uint8Array.from({ length: 32 }, (_, index) =>
    Number.parseInt(request.key.slice(index * 2, index * 2 + 2), 16),
  );
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// The key travels through the OS link. Only the encrypted result travels over loopback HTTP.
export async function sealChromePairingResult(
  request: ChromePairingRequest,
  result: ChromePairingResult,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await callbackKey(request),
    new TextEncoder().encode(JSON.stringify(result)),
  );
  const message = new Uint8Array(iv.byteLength + body.byteLength);
  message.set(iv);
  message.set(new Uint8Array(body), iv.byteLength);
  return message;
}

export async function openChromePairingResult(
  request: ChromePairingRequest,
  message: ArrayBuffer,
): Promise<ChromePairingResult> {
  const bytes = new Uint8Array(message);
  const data = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12) },
    await callbackKey(request),
    bytes.subarray(12),
  );
  return decodeChromePairingResult(JSON.parse(new TextDecoder().decode(data)));
}
