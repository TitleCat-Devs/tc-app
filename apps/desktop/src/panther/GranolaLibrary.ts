// oxlint-disable effecttsgo/node-builtin-import -- Opaque per-employee filenames and in-flight identity checks.
import * as NodeCrypto from "node:crypto";
import { GranolaRequest, type GranolaResponse } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { PANTHER_GRANOLA_CHANNEL } from "./channels.ts";
import { fetchGranola } from "./GranolaApi.ts";

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const employeeFrom = Schema.decodeUnknownOption(Schema.Struct({ employee: Schema.String }));
const decodeRequest = Schema.decodeUnknownOption(GranolaRequest);
const storageError = { type: "error", code: "storage" } as const;
const mutations = Semaphore.makeUnsafe(1);
const workspaceApi = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/api`;

async function identify(token: string, send = fetch) {
  try {
    const options: RequestInit = {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    };
    let response = await send(`${workspaceApi}/identity`, options);
    // Older deployments expose the same verified employee via a heavier connection check.
    if (response.status === 404) {
      await response.body?.cancel();
      response = await send(`${workspaceApi}/connections`, options);
    }
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const result = employeeFrom(await response.json());
    const email = Option.isSome(result) && result.value.employee.trim().toLowerCase();
    return email ? digest(email) : null;
  } catch {
    return null;
  }
}

// A renderer-supplied email (including the saved one on a shared Mac) cannot select a credential.
const checking = new Map<string, Promise<string | null>>();
function currentEmployee(token: string) {
  const tokenHash = digest(token);
  const existing = checking.get(tokenHash);
  if (existing) return existing;
  const owner = identify(token).finally(() => checking.delete(tokenHash));
  checking.set(tokenHash, owner);
  return owner;
}

const perform = Effect.fn("panther.granola")(function* (raw: unknown) {
  // An ordinary IPC schema error can include the rejected payload in logs and in the renderer.
  const decoded = decodeRequest(raw);
  if (Option.isNone(decoded)) return { type: "error", code: "invalid" } as const;
  const { operation, token } = decoded.value;
  const owner = yield* Effect.promise(() => currentEmployee(token));
  if (!owner) return { type: "error", code: "session" } as const;

  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const directory = env.path.join(env.stateDir, "granola");
  const file = env.path.join(directory, `${owner}.key`);
  if (operation.type === "disconnect") {
    yield* fs.remove(file, { force: true }).pipe(mutations.withPermits(1));
    return { type: "status", connected: false } as const;
  }
  const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
  if (!(yield* storage.isEncryptionAvailable)) return storageError;
  if (env.platform === "linux") {
    const backend = yield* storage.selectedStorageBackend;
    if (Option.isNone(backend) || backend.value === "basic_text" || backend.value === "unknown") {
      return storageError;
    }
  }

  const prefix = `granola:v1:${owner}:`;
  if (operation.type === "connect") {
    return yield* Effect.gen(function* () {
      const verified = yield* Effect.promise(() => fetchGranola(operation.key, { type: "verify" }));
      if (verified.type === "error") return verified;
      const encrypted = yield* storage.encryptString(prefix + operation.key);
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
      yield* fs
        .writeFile(temp, encrypted, { mode: 0o600, flag: "wx" })
        .pipe(
          Effect.andThen(fs.rename(temp, file)),
          Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)),
        );
      return { type: "status", connected: true } as const;
    }).pipe(mutations.withPermits(1));
  }

  const connected = yield* fs.exists(file);
  if (operation.type === "status") return { type: "status", connected } as const;
  if (!connected) return { type: "error", code: "disconnected" } as const;
  const credential = yield* storage.decryptString(yield* fs.readFile(file));
  if (!credential.startsWith(prefix)) return storageError;
  return yield* Effect.promise(() => fetchGranola(credential.slice(prefix.length), operation));
});

export const granola = {
  channel: PANTHER_GRANOLA_CHANNEL,
  handler: (raw: unknown) =>
    perform(raw).pipe(
      Effect.orElseSucceed(() => storageError),
      Effect.map((response): GranolaResponse => response),
    ),
};
