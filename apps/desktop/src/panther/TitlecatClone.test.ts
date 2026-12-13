import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { checkTitlecatCloneAccess } from "./TitlecatClone.ts";

const desktopEnvironment = DesktopEnvironment.layer({
  dirname: "/repo/apps/desktop/src",
  homeDirectory: "/home/test",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "1.0.0",
  appPath: "/repo",
  isPackaged: true,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
}).pipe(Layer.provide(Layer.merge(NodePath.layer, DesktopConfig.layerTest({}))));

const noCredential =
  "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
const denied = "fatal: repository 'https://someone:private@github.com/org/repo' not found";

function desktop(responses: Array<string | Deferred.Deferred<void>>) {
  const commands: ChildProcess.StandardCommand[] = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") return yield* Effect.die("unexpected pipe");
      commands.push(command);
      const response = responses.shift();
      if (response === undefined) return yield* Effect.die("unexpected command");
      if (typeof response !== "string") {
        yield* Deferred.succeed(response, undefined);
        return yield* Effect.never;
      }
      const code = ChildProcessSpawner.ExitCode(response ? 128 : 0);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.encodeText(Stream.make(response)),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const layer = Layer.merge(
    desktopEnvironment,
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  const request = (action: unknown, url = "panther://app/#/setup") =>
    checkTitlecatCloneAccess
      .handler(action, { sender: { id: 1 }, senderFrame: { url } })
      .pipe(Effect.provide(layer));
  return { request, commands };
}

it.effect(
  "offers browser approval only after both Git transports fail, then verifies repository access",
  () =>
    Effect.gen(function* () {
      const { request, commands } = desktop([noCredential, "Permission denied", "", denied, ""]);
      assert.strictEqual(yield* request("check"), "sign-in");
      assert.strictEqual(yield* request("sign-in"), "denied");
      assert.strictEqual(yield* request("sign-in"), "https");
      const https = [
        "ls-remote",
        "--exit-code",
        "--",
        "https://github.com/TitleCat-Devs/titlecat.git",
        "HEAD",
      ];
      assert.deepStrictEqual(
        commands.map(({ args }) => args),
        [
          https,
          ["ls-remote", "--exit-code", "--", "git@github.com:TitleCat-Devs/titlecat.git", "HEAD"],
          ["credential-manager", "--version"],
          https,
          https,
        ],
      );
      assert.deepStrictEqual(
        commands.map(({ options }) => options.env?.GCM_INTERACTIVE),
        ["false", "false", "false", "true", "true"],
      );
      for (const { command, options } of commands) {
        assert.strictEqual(command, "git");
        assert.strictEqual(options.env?.GIT_TERMINAL_PROMPT, "0");
        assert.strictEqual(options.env?.GCM_GITHUB_AUTHMODES, "browser");
        assert.strictEqual(options.env?.SSH_ASKPASS_REQUIRE, "never");
      }
    }),
);

it.effect(
  "preserves SSH access and distinguishes missing tools, denial and connectivity without echoing git output",
  () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* desktop([denied, ""]).request("check"), "ssh");
      assert.strictEqual(
        yield* desktop([noCredential, "no key", "missing"]).request("check"),
        "install-helper",
      );
      assert.strictEqual(
        yield* desktop(["xcode-select: no developer tools"]).request("check"),
        "install-git",
      );
      assert.strictEqual(yield* desktop([denied, "no key"]).request("check"), "denied");
      assert.strictEqual(
        yield* desktop(["could not resolve host"]).request("check"),
        "unavailable",
      );
    }),
);

it.effect(
  "rejects foreign frames and caller-provided remotes and cancels pending GitHub approval",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const { request, commands } = desktop([started, ""]);
      assert.strictEqual(yield* request("sign-in", "https://app/"), "cancelled");
      assert.isTrue(
        yield* Effect.isFailure(
          request({ action: "sign-in", remoteUrl: "https://example.test/a" }),
        ),
      );
      assert.strictEqual(commands.length, 0);
      const first = yield* request("sign-in").pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* request("cancel");
      assert.strictEqual(yield* Fiber.join(first), "cancelled");
      assert.strictEqual(yield* request("check"), "https");
    }),
);
