import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import { PANTHER_DRAFT_KEY_CHANNEL } from "./channels.ts";

const prefix = "panther:draft-key:v1:";
const maxWrappedLength = 1024;
const linuxKeyrings = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

// On Linux, Chromium can still read legacy v10 ciphertext made with a fixed fallback password.
function isLinuxFallback(platform: NodeJS.Platform, bytes: Buffer) {
  return platform === "linux" && bytes.toString("latin1", 0, 3) === "v10";
}

function decodeWrapped(raw: unknown) {
  if (typeof raw !== "string" || !raw.length || raw.length > maxWrappedLength) return null;
  const bytes = Buffer.from(raw, "base64");
  return bytes.toString("base64") === raw ? { bytes, wrapped: raw } : null;
}

export const pantherDraftKey = {
  channel: PANTHER_DRAFT_KEY_CHANNEL,
  handler: Effect.fn("panther.draftKey")(
    function* (raw: unknown, event?: DesktopIpcInvokeEvent) {
      const env = yield* DesktopEnvironment.DesktopEnvironment;
      const frame = event?.senderFrame;
      // DesktopIpc already checks the main window and top frame. Dev can proxy a remote URL.
      if (
        !Predicate.hasProperty(frame, "url") ||
        typeof frame.url !== "string" ||
        !frame.url.startsWith(getDesktopUrl(env.isDevelopment)) ||
        (env.isDevelopment &&
          !Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname)))
      ) {
        return null;
      }

      const existing = raw === undefined ? undefined : decodeWrapped(raw);
      if (existing === null) return null;
      const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
      if (!(yield* storage.isEncryptionAvailable)) return null;
      if (env.platform === "linux") {
        const backend = yield* storage.selectedStorageBackend;
        if (Option.isNone(backend) || !linuxKeyrings.has(backend.value)) return null;
      } else if (env.platform !== "darwin" && env.platform !== "win32") {
        return null;
      }

      if (existing) {
        if (isLinuxFallback(env.platform, existing.bytes)) return null;
        const plaintext = yield* storage.decryptString(existing.bytes);
        if (!plaintext.startsWith(prefix)) return null;
        const key = plaintext.slice(prefix.length);
        return /^[0-9a-f]{64}$/.test(key) ? { key, wrapped: existing.wrapped } : null;
      }

      const random = yield* SecureRandom.SecureRandom;
      const key = Hex.encode(yield* random.randomBytes(32));
      const ciphertext = Buffer.from(yield* storage.encryptString(prefix + key));
      if (!ciphertext.length || isLinuxFallback(env.platform, ciphertext)) return null;
      const wrapped = ciphertext.toString("base64");
      return wrapped.length <= maxWrappedLength ? { key, wrapped } : null;
    },
    // Electron logs rejected handlers. Reject in preload without exposing the payload or cause.
    Effect.orElseSucceed(() => null),
  ),
};
