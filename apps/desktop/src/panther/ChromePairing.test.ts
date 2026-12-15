// oxlint-disable effecttsgo/node-builtin-import -- Deliberately send an invalid HTTP Host header without fetch replacing it.
import * as NodeHttp from "node:http";
import { it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  chromePairingCallbackPath,
  newChromePairingRequest,
  openChromePairingResult,
  sealChromePairingResult,
} from "@t3tools/shared/panther/chromePairing";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";

import { openChromePairingCallback } from "./ChromePairing.ts";

function receive(url: URL, options: NodeHttp.RequestOptions = {}) {
  return new Promise<{
    readonly status: number | undefined;
    readonly headers: NodeHttp.IncomingHttpHeaders;
    readonly body: Uint8Array<ArrayBuffer>;
  }>((resolve, reject) => {
    const request = NodeHttp.request(url, options, (response) => {
      const body: Buffer[] = [];
      response.on("data", (chunk: Buffer) => body.push(chunk));
      response.once("error", reject);
      response.once("end", () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: new Uint8Array(Buffer.concat(body)),
        }),
      );
    });
    request.once("error", reject);
    request.end();
  });
}

it.live("hands off only on the exact callback and closes with its scope", () =>
  Effect.gen(function* () {
    const request = newChromePairingRequest();
    const callback = new URL(
      chromePairingCallbackPath(request),
      `http://127.0.0.1:${request.port}`,
    );
    const result = {
      status: "approved",
      environmentId: EnvironmentId.make("local-test"),
      host: "http://127.0.0.1:3773",
      credential: "example-single-use-pairing-code",
    } as const;

    yield* Effect.scoped(
      Effect.gen(function* () {
        const deliver = yield* openChromePairingCallback(request);
        if (deliver === null) throw new Error("Could not bind to test port");
        const pending = yield* Effect.promise(() => receive(callback));
        expect(pending.status).toBe(204);
        expect(pending.body).toHaveLength(0);

        const payload = yield* Effect.promise(() => sealChromePairingResult(request, result));
        const delivered = deliver(payload);
        const [wrongPath, wrongHost, wrongMethod] = yield* Effect.promise(() =>
          Promise.all([
            receive(new URL("/wrong", callback)),
            receive(callback, { headers: { host: `localhost:${request.port}` } }),
            receive(callback, { method: "POST" }),
          ]),
        );
        expect([wrongPath.status, wrongHost.status, wrongMethod.status]).toEqual([404, 404, 404]);

        const response = yield* Effect.promise(() => receive(callback));
        expect(response.status).toBe(200);
        expect(response.headers["access-control-allow-origin"]).toBeUndefined();
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.headers["content-type"]).toBe("application/octet-stream");
        expect(new TextDecoder().decode(response.body)).not.toContain(result.credential);
        expect(
          yield* Effect.promise(() => openChromePairingResult(request, response.body.buffer)),
        ).toEqual(result);
        yield* Effect.promise(() => delivered);
      }),
    );

    expect(
      yield* Effect.promise(() =>
        receive(callback).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false);
  }),
);
