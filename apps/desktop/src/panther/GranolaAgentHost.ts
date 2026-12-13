import { GranolaAgentRead, GranolaAgentResult, type GranolaAgentReply } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import { PANTHER_GRANOLA_AGENT_CHANNEL } from "./channels.ts";

const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(GranolaAgentRead));
const decodeResult = Schema.decodeUnknownOption(GranolaAgentResult);
const unavailable = { error: "unavailable" } as const;

// The primary backend has a private pair of pipes. Never broadcast a reply on the shared
// browser event stream, which other backends also subscribe to.
export const withGranolaAgentReads = Effect.gen(function* () {
  const browser = yield* DesktopBrowserHost.DesktopBrowserHost;
  const windows = yield* ElectronWindow.ElectronWindow;
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const scope = yield* Scope.Scope;
  const replies = yield* PubSub.unbounded<Uint8Array>();
  const read = Effect.fn("panther.granola.agentRead")(function* (input: GranolaAgentRead) {
    const main = yield* windows.main;
    if (Option.isNone(main) || main.value.isDestroyed()) return unavailable;
    const contents = main.value.webContents;
    if (!contents.mainFrame.url.startsWith(getDesktopUrl(env.isDevelopment))) return unavailable;
    return yield* Effect.callback<GranolaAgentResult>((resume) => {
      const { port1, port2 } = new Electron.MessageChannelMain();
      port1.once("message", ({ data }) => {
        resume(Effect.succeed(Option.getOrElse(decodeResult(data), () => unavailable)));
        port1.close();
      });
      port1.once("close", () => resume(Effect.succeed(unavailable)));
      port1.start();
      contents.postMessage(PANTHER_GRANOLA_AGENT_CHANNEL, input, [port2]);
      return Effect.sync(() => port1.close());
    });
  });
  return DesktopBrowserHost.DesktopBrowserHost.of({
    ...browser,
    events: Stream.merge(browser.events, Stream.fromPubSub(replies)),
    handleCommandLine(line) {
      if (!line.startsWith('{"type":"granolaRead"')) return browser.handleCommandLine(line);
      const request = decodeRequest(line);
      if (Option.isNone(request)) return Effect.void;
      const { requestId } = request.value;
      return read(request.value).pipe(
        Effect.timeout("45 seconds"),
        Effect.catchCause(() => Effect.succeed(unavailable)),
        Effect.flatMap((result) => {
          const reply: GranolaAgentReply = { type: "granolaReply", requestId, result };
          return PubSub.publish(replies, Buffer.from(JSON.stringify(reply) + "\n"));
        }),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    },
  });
});
