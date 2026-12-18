#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Net from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

class KitSmokeError extends Schema.TaggedError<KitSmokeError>()("KitSmokeError", {
  message: Schema.String,
}) {}

const decodeStatus = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.String,
      detail: Schema.optional(Schema.String),
    }),
  ),
);

const smoke = Effect.fn("PantherKitSmoke.verify")(function* (input: {
  readonly executable: string;
  readonly version: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const net = yield* Net.NetService;
  const executable = path.resolve(input.executable);
  const scratch = yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "panther-kit-" });
  yield* fs.chmod(scratch, 0o700);
  const socket = path.join(scratch, "kit.sock");
  const base = path.join(scratch, "state");
  const work = path.join(scratch, "project");
  yield* fs.makeDirectory(work);
  const env = {
    HOME: scratch,
    USERPROFILE: scratch,
    PATH: "/usr/bin:/bin",
    T3CODE_TELEMETRY_ENABLED: "false",
  };
  const capture = Effect.fn("PantherKitSmoke.capture")(function* (
    command: ChildProcess.StandardCommand,
  ) {
    const child = yield* spawner.spawn(command);
    const [stdout, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
      { concurrency: 2 },
    );
    if (Number(exitCode) !== 0) {
      return yield* new KitSmokeError({ message: `${command.command} exited with ${exitCode}` });
    }
    return stdout;
  }, Effect.scoped);
  const run = (args: ReadonlyArray<string>) =>
    capture(ChildProcess.make(executable, args, { env, extendEnv: false }));
  const reportedVersion = yield* run(["--version"]);
  if (!reportedVersion.trim().endsWith(input.version)) {
    return yield* new KitSmokeError({ message: `Unexpected version ${reportedVersion.trim()}` });
  }
  const added = yield* run(["project", "add", "--base-dir", base, "--title", "Smoke", work]);
  const project = /Added project ([\w-]+) /u.exec(added)?.[1];
  if (!project)
    return yield* new KitSmokeError({ message: "Could not register the smoke project." });
  const port = yield* net.findAvailablePort(47800);
  yield* spawner.spawn(
    ChildProcess.make(
      executable,
      [
        "start",
        "--mode",
        "desktop",
        "--no-browser",
        "--base-dir",
        base,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        work,
      ],
      {
        cwd: work,
        env: { ...env, PANTHER_KIT_SOCKET: socket, PANTHER_KIT_PROJECT_ID: project },
        extendEnv: false,
        stdout: "inherit",
        stderr: "inherit",
      },
    ),
  );
  const ids = { threadId: `kit-${"1".repeat(32)}`, requestId: "2".repeat(32) };
  const args = [
    "--silent",
    "--show-error",
    "--fail",
    "--max-time",
    "2",
    "--header",
    "Content-Type: application/json",
  ];
  const request = (transport: ReadonlyArray<string>, url: string, payload: object) =>
    capture(
      ChildProcess.make("curl", [
        ...args,
        ...transport,
        "--data",
        JSON.stringify({ ...ids, ...payload }),
        url,
      ]),
    );
  const call = (payload: object) =>
    request(["--unix-socket", socket], "http://localhost/kit", payload);
  const result = yield* call({ op: "status" }).pipe(
    Effect.retry({ times: 30, schedule: Schedule.spaced("1 second") }),
    Effect.flatMap(decodeStatus),
  );
  const entry = yield* fs.stat(socket);
  if (result.status !== "unknown" || (entry.mode & 0o777) !== 0o600) {
    return yield* new KitSmokeError({ message: "Kit socket was not ready with private access." });
  }
  const readiness = yield* call({ op: "readiness" }).pipe(Effect.flatMap(decodeStatus));
  if (readiness.status !== "starting") {
    return yield* new KitSmokeError({
      message: "Kit reported readiness without a configured provider.",
    });
  }
  const exposed = yield* request([], `http://127.0.0.1:${port}/kit`, { op: "status" }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (exposed) return yield* new KitSmokeError({ message: "Kit answered on the TCP listener." });
  for (const backend of ["claude", "codex", "antigravity"]) {
    const reply = yield* call({
      op: "turn",
      backend,
      providerInstanceId: "missing-smoke-provider",
      model: "synthetic",
      effort: "high",
      prompt: "Synthetic build check",
    }).pipe(Effect.flatMap(decodeStatus));
    if (reply.status !== "failed" || reply.detail !== "provider_unavailable") {
      return yield* new KitSmokeError({ message: `Unexpected reply for ${backend}.` });
    }
  }
  yield* Effect.log(
    "Verified private Kit socket, request routing for three providers, and TCP isolation.",
  );
}, Effect.scoped);

const command = Command.make(
  "panther-kit-smoke",
  {
    executable: Flag.String("executable"),
    version: Flag.String("version"),
  },
  smoke,
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, Net.layer)),
    NodeRuntime.runMain,
  );
}
