import { TitlecatCloneAccess, TitlecatCloneAction } from "@t3tools/contracts";
import { TITLECAT_REMOTE_URL, TITLECAT_SSH_REMOTE_URL } from "@t3tools/shared/forkBrand";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { PANTHER_CLONE_ACCESS_CHANNEL } from "./channels.ts";

// Git diagnostics can include credentials. Keep just a bounded tail here and only return a category.
const runGit = Effect.fn("panther.checkTitlecatGit")(
  function* (args: readonly string[], interactive: boolean) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("git", args, {
        cwd: env.stateDir,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        extendEnv: true,
        env: {
          LANGUAGE: "C",
          GCM_INTERACTIVE: interactive ? "true" : "false",
          GCM_GITHUB_AUTHMODES: "browser",
          GIT_ASKPASS: "",
          GIT_TERMINAL_PROMPT: "0",
          SSH_ASKPASS: "",
          SSH_ASKPASS_REQUIRE: "never",
        },
      }),
    );
    const [code, detail] = yield* Effect.all(
      [
        child.exitCode,
        child.stderr.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (tail, chunk) => (tail + chunk).slice(-4096),
          ),
        ),
      ],
      { concurrency: 2 },
    );
    if (code === 0) return "ok" as const;
    if (/xcode-select:|invalid active developer path/i.test(detail)) return "install-git" as const;
    if (
      /could not read (?:Username|Password)|terminal prompts disabled|interactivity has been disabled/i.test(
        detail,
      )
    )
      return "sign-in" as const;
    if (/repository .*not found|access denied|error: 403|SAML SSO/i.test(detail))
      return "denied" as const;
    if (/authentication failed/i.test(detail)) return "sign-in" as const;
    return "unavailable" as const;
  },
  Effect.scoped,
  (effect, _args, interactive) =>
    effect.pipe(
      Effect.timeout(interactive ? "3 minutes" : "12 seconds"),
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.succeed(
            error.reason._tag === "NotFound" ? ("install-git" as const) : ("unavailable" as const),
          ),
        TimeoutError: () => Effect.succeed("unavailable" as const),
      }),
    ),
);

const readHead = (remote: string) => ["ls-remote", "--exit-code", "--", remote, "HEAD"];
const check = Effect.fn("panther.checkTitlecatAccess")(function* (interactive: boolean) {
  const https = yield* runGit(readHead(TITLECAT_REMOTE_URL), interactive);
  if (https === "ok") return "https" as const;
  if (interactive || (https !== "sign-in" && https !== "denied")) return https;
  if ((yield* runGit(readHead(TITLECAT_SSH_REMOTE_URL), false)) === "ok") return "ssh" as const;
  if (https === "denied") return https;
  return (yield* runGit(["credential-manager", "--version"], false)) === "ok"
    ? ("sign-in" as const)
    : ("install-helper" as const);
});

let pending: Deferred.Deferred<"cancelled"> | undefined;

export const checkTitlecatCloneAccess = DesktopIpc.makeIpcMethod({
  channel: PANTHER_CLONE_ACCESS_CHANNEL,
  payload: TitlecatCloneAction,
  result: TitlecatCloneAccess,
  handler: Effect.fn("panther.checkTitlecatCloneAccess")(function* (action, event) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const frame = event?.senderFrame;
    if (
      !Predicate.hasProperty(frame, "url") ||
      typeof frame.url !== "string" ||
      !frame.url.startsWith(getDesktopUrl(env.isDevelopment)) ||
      (env.isDevelopment &&
        !Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname)))
    )
      return "cancelled" as const;
    if (action === "cancel") {
      if (pending) yield* Deferred.succeed(pending, "cancelled");
      return "cancelled" as const;
    }
    if (pending) return "unavailable" as const;
    pending = Deferred.makeUnsafe<"cancelled">();
    return yield* check(action === "sign-in").pipe(
      Effect.raceFirst(Deferred.await(pending)),
      Effect.ensuring(
        Effect.sync(() => {
          pending = undefined;
        }),
      ),
    );
  }),
});
