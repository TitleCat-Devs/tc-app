import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { GranolaRequest } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterEach, vi } from "vite-plus/test";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { fetchGranola } from "./GranolaApi.ts";
import { granola } from "./GranolaLibrary.ts";

const id = "not_1234567890ABCD";
const created = "2026-03-05T12:06:00Z";
const identity = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/api/identity`;
const connections = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/api/connections`;
const base = "https://public-api.granola.ai/v1/";

const makeClient = Effect.fn(function* (backend?: string) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "panther-granola-test-" });
  const environment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: home,
    platform: backend ? "linux" : "darwin",
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
    ),
  );
  const encrypted = new Map<number, string>();
  const storage = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(true),
    selectedStorageBackend: Effect.succeed(Option.fromNullishOr(backend)),
    encryptString: (value) => {
      const handle = encrypted.size + 1;
      encrypted.set(handle, value);
      return Effect.succeed(new Uint8Array([handle]));
    },
    decryptString: (bytes) => Effect.succeed(encrypted.get(bytes[0] ?? 0) ?? ""),
  });
  const request = (token: string, operation: GranolaRequest["operation"]) =>
    granola.handler({ token, operation }).pipe(Effect.provide(Layer.merge(environment, storage)));
  const { path, stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
    Effect.provide(environment),
  );
  return { request, path, directory: path.join(stateDir, "granola") };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Granola desktop credentials", () => {
  it.effect(
    "keeps a working encrypted key through failed replacement and isolates the next employee",
    () =>
      Effect.gen(function* () {
        const { request, path, directory } = yield* makeClient();
        const fs = yield* FileSystem.FileSystem;
        const calls: string[] = [];
        vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
          const auth = new Headers(init.headers).get("Authorization");
          calls.push(`${url} ${auth} ${init.redirect}`);
          if (url === identity) {
            return Response.json({
              employee: auth === "Bearer alice" ? "Alice@local.example" : "Bob@local.example",
            });
          }
          return auth === "Bearer grn_working"
            ? Response.json({ notes: [], hasMore: false })
            : new Response("grn_bad", { status: 401 });
        });
        assert.deepStrictEqual(yield* request("alice", { type: "connect", key: "grn_working" }), {
          type: "status",
          connected: true,
        });
        assert.deepStrictEqual(yield* request("alice", { type: "connect", key: "grn_bad" }), {
          type: "error",
          code: "key",
        });
        const files = yield* fs.readDirectory(directory);
        assert.strictEqual(files.length, 1);
        assert.deepStrictEqual(
          yield* fs.readFile(path.join(directory, files[0]!)),
          new Uint8Array([1]),
        );
        for (const operation of [
          { type: "notes" },
          { type: "personal", id },
          { type: "transcript", id },
        ] as const) {
          assert.deepStrictEqual(yield* request("bob", operation), {
            type: "error",
            code: "disconnected",
          });
        }
        yield* request("bob", { type: "disconnect" });
        assert.deepStrictEqual(yield* request("alice", { type: "notes" }), {
          type: "notes",
          notes: [],
          cursor: null,
          incomplete: false,
        });
        yield* request("alice", { type: "disconnect" });
        assert.deepStrictEqual(yield* fs.readDirectory(directory), []);
        assert.deepStrictEqual(yield* request("alice", { type: "status" }), {
          type: "status",
          connected: false,
        });
        assert.deepStrictEqual(calls, [
          `${identity} Bearer alice error`,
          `${base}notes?page_size=1 Bearer grn_working error`,
          `${identity} Bearer alice error`,
          `${base}notes?page_size=1 Bearer grn_bad error`,
          `${identity} Bearer bob error`,
          `${identity} Bearer bob error`,
          `${identity} Bearer bob error`,
          `${identity} Bearer bob error`,
          `${identity} Bearer alice error`,
          `${base}notes?page_size=30 Bearer grn_working error`,
          `${identity} Bearer alice error`,
          `${identity} Bearer alice error`,
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back only for an absent identity route and fails closed on a denied session",
    () =>
      Effect.gen(function* () {
        const { request } = yield* makeClient();
        let legacyChecks = 0;
        vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
          if (url === connections) {
            legacyChecks += 1;
            return Response.json({ employee: "user@local.example" });
          }
          const legacy = new Headers(init.headers).get("Authorization") === "Bearer legacy";
          return new Response(null, { status: legacy ? 404 : 403 });
        });
        assert.deepStrictEqual(yield* request("legacy", { type: "status" }), {
          type: "status",
          connected: false,
        });
        assert.deepStrictEqual(yield* request("denied", { type: "status" }), {
          type: "error",
          code: "session",
        });
        assert.strictEqual(legacyChecks, 1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects malformed or misrouted secrets before any request and refuses plaintext storage",
    () =>
      Effect.gen(function* () {
        const { request, directory } = yield* makeClient("basic_text");
        const fs = yield* FileSystem.FileSystem;
        const send = vi.fn(() => Response.json({ employee: "user@local.example" }));
        vi.stubGlobal("fetch", send);
        const invalid = { type: "error", code: "invalid" } as const;
        assert.deepStrictEqual(
          yield* request("private", { type: "connect", key: "unrelated-secret" }),
          invalid,
        );
        assert.deepStrictEqual(yield* request("private", { type: "note", id: "../me" }), invalid);
        assert.strictEqual(send.mock.calls.length, 0);
        assert.deepStrictEqual(
          yield* request("private", { type: "connect", key: "grn_protected" }),
          {
            type: "error",
            code: "storage",
          },
        );
        assert.strictEqual(yield* fs.exists(directory), false);
        assert.strictEqual(send.mock.calls.length, 1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Granola read boundary", () => {
  it("only returns handwritten text on a separate personal request and drops signed media URLs", async () => {
    const note = {
      id,
      title: null,
      owner: { name: "Owner" },
      created_at: created,
      summary_text: "Shareable summary",
      web_url: "https://notes.granola.ai.attacker.example/d/123",
      private_notes_markdown: "Private",
      attachments: [
        {
          id: "att_1234567890ABCD",
          object: "attachment",
          type: "screenshot",
          url: "https://example.test/image?signature=secret",
          url_expires_at: "2026-03-05T13:06:00Z",
          width: 1280,
          height: 720,
          captured_at: created,
          description: "Private screen",
        },
        {
          id: "att_1234567890DCBA",
          object: "attachment",
          type: "photo",
          url: "https://example.test/photo",
          width: 1024,
          height: 768,
        },
      ],
    };
    const send = async () => Response.json(note);
    const result = await fetchGranola("grn_test", { type: "note", id }, send);
    assert.deepStrictEqual(result, {
      type: "note",
      note: {
        id,
        owner: "Owner",
        createdAt: created,
        meetingAt: created,
        title: "Untitled meeting",
        url: null,
        summary: "Shareable summary",
        attendees: [],
        passages: [],
        hasPersonalNotes: true,
      },
    });
    const withoutMedia = await fetchGranola("grn_test", { type: "note", id }, async () =>
      Response.json({ ...note, attachments: [] }),
    );
    assert.deepStrictEqual(withoutMedia, result);
    const linked = await fetchGranola("grn_test", { type: "note", id }, async () =>
      Response.json({ ...note, web_url: "https://notes.granola.ai/d/meeting?signed=hidden#page" }),
    );
    assert.strictEqual(
      linked.type === "note" && linked.note.url,
      "https://notes.granola.ai/d/meeting",
    );
    assert.deepStrictEqual(await fetchGranola("grn_test", { type: "personal", id }, send), {
      type: "personal",
      text: "Private",
    });
  });

  it("uses only the search cursor on continuation and page reads for long transcripts", async () => {
    const calls: Array<{
      url: string;
      method?: string | undefined;
      body?: BodyInit | null | undefined;
    }> = [];
    const send: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method, body: init?.body });
      return Response.json({ notes: [], transcript: [], hasMore: true, cursor: "c+/=" });
    };
    const filters = {
      type: "notes",
      participant: "example.com",
      search: "Contract",
      transcripts: true,
    } as const;
    const first = await fetchGranola("grn_test", filters, send);
    assert.deepStrictEqual(first, { type: "notes", notes: [], cursor: "c+/=", incomplete: false });
    await fetchGranola("grn_test", { ...filters, cursor: "c+/=" }, send);
    await fetchGranola("grn_test", { type: "transcript", id, from: created }, send);
    await fetchGranola("grn_test", { type: "transcript", id, from: created, cursor: "c+/=" }, send);
    assert.deepStrictEqual(calls, [
      {
        url: `${base}notes/transcripts/search`,
        method: "POST",
        body: JSON.stringify({ keywords: ["Contract"], participant: "example.com", page_size: 30 }),
      },
      {
        url: `${base}notes/transcripts/search`,
        method: "POST",
        body: JSON.stringify({ cursor: "c+/=" }),
      },
      {
        url: `${base}notes/${id}/transcript?page_size=100&from_time=2026-03-05T12%3A06%3A00Z`,
        method: "GET",
        body: undefined,
      },
      {
        url: `${base}notes/${id}/transcript?page_size=100&cursor=c%2B%2F%3D`,
        method: "GET",
        body: undefined,
      },
    ]);
  });
});
