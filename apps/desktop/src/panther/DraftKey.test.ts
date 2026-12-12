import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { pantherDraftKey } from "./DraftKey.ts";

vi.mock("electron", () => ({}));

function desktop(
  options: {
    platform?: NodeJS.Platform;
    backend?: string;
    available?: boolean;
    devServer?: string;
  } = {},
) {
  const sealed = new Map<string, string>();
  const seal = (plaintext: string) => {
    const bytes = Buffer.from([sealed.size + 1]);
    sealed.set(bytes.toString("base64"), plaintext);
    return bytes;
  };
  const decryptString = vi.fn((bytes: Uint8Array) => {
    const plaintext = sealed.get(Buffer.from(bytes).toString("base64"));
    return plaintext === undefined
      ? Effect.fail(new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "private" }))
      : Effect.succeed(plaintext);
  });
  let nextByte = 0xab;
  const services = Layer.mergeAll(
    Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
      platform: options.platform ?? "darwin",
      isDevelopment: !!options.devServer,
      devServerUrl: Option.map(Option.fromUndefinedOr(options.devServer), (url) => new URL(url)),
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(nextByte++)),
    ),
    Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
      isEncryptionAvailable: Effect.succeed(options.available ?? true),
      selectedStorageBackend: Effect.succeed(Option.fromUndefinedOr(options.backend)),
      encryptString: (value) => Effect.succeed(seal(value)),
      decryptString,
    }),
  );
  const request = (raw?: unknown, url = "panther://app/#/threads") =>
    pantherDraftKey
      .handler(raw, { sender: { id: 1 }, senderFrame: { url } })
      .pipe(Effect.provide(services));
  return { request, sealed, seal, decryptString };
}

it.effect("wraps only fresh 32-byte draft keys and restores the original key on this device", () =>
  Effect.gen(function* () {
    const { request, sealed } = desktop();
    const first = yield* request();
    assert.isNotNull(first);
    assert.deepStrictEqual(first, { key: "ab".repeat(32), wrapped: "AQ==" });
    assert.strictEqual(sealed.get(first.wrapped), `panther:draft-key:v1:${first.key}`);
    assert.strictEqual((yield* request())?.key, "ac".repeat(32));
    assert.deepStrictEqual(yield* request(first.wrapped), first);
    assert.isNull(yield* desktop().request(first.wrapped));
  }),
);

it.effect(
  "rejects malformed or oversized input before decryption and never replaces an invalid key",
  () =>
    Effect.gen(function* () {
      const { request, sealed, seal, decryptString } = desktop();
      for (const raw of [null, {}, "", "AQ==\n", "AR==", "A".repeat(1028)]) {
        assert.isNull(yield* request(raw));
      }
      assert.strictEqual(decryptString.mock.calls.length, 0);
      assert.strictEqual(sealed.size, 0);
      const key = "ab".repeat(32);
      for (const plaintext of [
        `granola:v1:${key}`,
        `panther:draft-key:v1:${key}0`,
        `panther:draft-key:v1:${key.toUpperCase()}`,
      ]) {
        assert.isNull(yield* request(seal(plaintext).toString("base64")));
      }
    }),
);

it.effect("refuses remote documents and development servers even in the main window", () =>
  Effect.gen(function* () {
    const { request, sealed } = desktop();
    for (const url of ["https://app/", "panther://app.example/", "panther-dev://app/"]) {
      assert.isNull(yield* request(undefined, url));
    }
    assert.strictEqual(sealed.size, 0);
    const devUrl = "panther-dev://app/";
    assert.isNull(
      yield* desktop({ devServer: "https://remote.example" }).request(undefined, devUrl),
    );
    assert.isNotNull(
      yield* desktop({ devServer: "http://127.0.0.1:5733" }).request(undefined, devUrl),
    );
  }),
);

it.effect("requires secure storage for both creating and restoring keys", () =>
  Effect.gen(function* () {
    for (const client of [
      desktop({ available: false }),
      desktop({ platform: "linux", backend: "basic_text" }),
      desktop({ platform: "linux", backend: "unknown" }),
      desktop({ platform: "linux" }),
    ]) {
      assert.isNull(yield* client.request());
      assert.isNull(yield* client.request("AQ=="));
      assert.strictEqual(client.sealed.size, 0);
      assert.strictEqual(client.decryptString.mock.calls.length, 0);
    }
    const linux = desktop({ platform: "linux", backend: "gnome_libsecret" });
    const created = yield* linux.request();
    assert.isNotNull(created);
    const fallback = Buffer.from("v10legacy").toString("base64");
    linux.sealed.set(fallback, `panther:draft-key:v1:${created.key}`);
    assert.isNull(yield* linux.request(fallback));
    assert.deepStrictEqual(yield* linux.request(created.wrapped), created);
  }),
);
