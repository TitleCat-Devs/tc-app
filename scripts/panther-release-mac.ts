#!/usr/bin/env node
// Builds, signs (Developer ID in this keychain), notarizes (notarytool profile panther-notarize)
// and publishes Panther for Apple silicon to the panther-updates feed. --dry-run skips the upload.
import { extractFile, listPackage } from "@electron/asar";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  FORK_CHROME_EXTENSION_PUBLIC_KEY,
  PANTHER_CONNECT_URL,
  PANTHER_MAC_RELEASE_URL,
} from "@t3tools/shared/forkBrand";
import {
  chromeExtensionArchive,
  isChromeVersion,
  maxChromeArchiveBytes,
} from "@t3tools/shared/panther/chromeExtension";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { packages } from "../apps/desktop/src/panther/workBrowser/packages.ts";
import {
  installStorePackage,
  packageDigest,
  isStoreBuildChanged,
} from "../apps/desktop/src/panther/workBrowser/storePackage.ts";
import { planPantherReleaseRetention, RELEASE_RETENTION_TAG } from "./panther/releaseRetention.ts";

const FEED_URL = PANTHER_MAC_RELEASE_URL;
const STACK = "panther-updates";
const NOTARY_PROFILE = "panther-notarize";
// The titlecat profile's own credentials and region, never a stray session from the shell.
const AWS_OVERRIDES = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
];

class ReleaseError extends Schema.TaggedError<ReleaseError>()("ReleaseError", {
  message: Schema.String,
}) {}

const fail = (message: string) => Effect.fail(new ReleaseError({ message }));

const run = Effect.fn("release.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly env?: Record<string, string>; readonly cwd?: string } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      stdout: "inherit",
      stderr: "inherit",
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env, extendEnv: true }),
    }),
  );
  if (Number(yield* child.exitCode) !== 0) return yield* fail(`${command} ${args[0]} failed.`);
});

const read = Effect.fn("release.read")(function* (
  command: string,
  args: ReadonlyArray<string>,
  env?: Record<string, string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      stderr: "ignore",
      ...(env === undefined ? {} : { env, extendEnv: false }),
    }),
  );
  // spawner.string also returns empty output when a silent upload fails.
  const [output, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
    { concurrency: 2 },
  );
  if (code !== 0) return yield* fail(`${command} ${args[0]} failed with exit code ${code}.`);
  return output.trim();
}, Effect.scoped);

const aws = Effect.fn("release.aws")(function* (args: ReadonlyArray<string>) {
  const environment = yield* HostProcess.Environment;
  const env = Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !AWS_OVERRIDES.includes(entry[0]),
    ),
  );
  return yield* read("aws", [...args, "--profile", "titlecat", "--region", "us-east-2"], env);
});

/** 1.YYYYMMDD.N: always above the last release, and readable as a date. */
const nextVersion = Effect.fn("release.nextVersion")(function* (requested?: string) {
  const now = DateTime.toPartsUtc(yield* DateTime.now);
  const day = `${now.year}${String(now.month).padStart(2, "0")}${String(now.day).padStart(2, "0")}`;
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.get(`${FEED_URL}/latest-mac.yml`);
  if (response.status !== 200) return yield* fail("Could not read the stable release feed.");
  const manifest = yield* response.text;
  const previous = /^version:\s*(\S+)/m.exec(manifest)?.[1];
  const [, previousDay, previousBuild] = /^1\.(\d{8})\.(\d+)$/.exec(previous ?? "") ?? [];
  if (!previousDay || !Number.isSafeInteger(Number(previousBuild) + 1)) {
    return yield* fail(
      "The stable feed has no valid Panther version. Aborting to avoid overwriting a release.",
    );
  }
  if (previousDay > day) {
    return yield* fail(
      `The feed already has ${previous}, newer than today. Check this Mac's date.`,
    );
  }
  if (requested) {
    const [, releaseDay, build] = /^1\.(\d{8})\.([1-9]\d?)$/.exec(requested) ?? [];
    if (
      !releaseDay ||
      releaseDay > day ||
      releaseDay < previousDay ||
      (releaseDay === previousDay && Number(build) <= Number(previousBuild))
    ) {
      return yield* fail(
        `Release version ${requested} must be newer than ${previous} and dated today or earlier.`,
      );
    }
    return requested;
  }
  return `1.${day}.${previousDay === day ? Number(previousBuild) + 1 : 1}`;
});

const preflight = Effect.fn("release.preflight")(function* () {
  if ((yield* HostProcess.Platform) !== "darwin" || (yield* HostProcess.Architecture) !== "arm64") {
    return yield* fail("Run this on an Apple silicon Mac.");
  }
  const identities = yield* read("security", ["find-identity", "-v", "-p", "codesigning"]);
  if (!identities.includes("Developer ID Application")) {
    return yield* fail("No Developer ID Application certificate in the keychain.");
  }
  yield* read("xcrun", ["notarytool", "history", "--keychain-profile", NOTARY_PROFILE]).pipe(
    Effect.catch(() =>
      fail(
        `No working notarytool profile "${NOTARY_PROFILE}" (xcrun notarytool store-credentials).`,
      ),
    ),
  );
  if ((yield* read("git", ["status", "--porcelain"])) !== "") {
    yield* Effect.logWarning(
      "Uncommitted changes are left out: the release builds the last commit.",
    );
  }
});

/**
 * A separate checkout of HEAD to build in. The dev app rebuilds apps/desktop/dist-electron in the
 * main checkout while it runs, and a release staged mid-rebuild shipped without its main.cjs.
 */
const releaseCheckout = (repoRoot: string, revision: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const checkout = path.join(path.dirname(repoRoot), "tc-app-release");
      if (yield* fs.exists(checkout)) {
        yield* run("git", ["worktree", "remove", "--force", checkout], { cwd: repoRoot });
      }
      yield* run("git", ["worktree", "add", "--detach", checkout, revision], { cwd: repoRoot });
      yield* run(path.join(repoRoot, "node_modules/.bin/vp"), ["i"], { cwd: checkout });
      return checkout;
    }),
    (checkout) =>
      // Its own scope: the release's scope is already closing and would stop the child at once.
      run("git", ["worktree", "remove", "--force", checkout], { cwd: repoRoot }).pipe(
        Effect.scoped,
        Effect.catch((error) =>
          Effect.logWarning(`Could not remove ${checkout}: ${error.message}`),
        ),
      ),
  );

const checkTitlecat = Effect.fn("release.checkTitlecat")(function* (directory: string) {
  const digest = yield* Effect.tryPromise({
    try: () => packageDigest(directory),
    catch: () => new ReleaseError({ message: "Couldn’t read the bundled TitleCat extension." }),
  });
  if (digest !== packages.TitleCat.bundled)
    return yield* fail("The bundled TitleCat extension does not match the reviewed program files.");
});

// An upgrade can succeed from a warm cache even when a new employee cannot install.
export const checkBrowserPackages = Effect.fn("release.checkBrowserPackages")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "panther-store-check-" });
  yield* Effect.forEach(
    Object.entries(packages),
    ([name, pkg]) =>
      "store" in pkg
        ? Effect.tryPromise({
            try: () => installStorePackage(pkg.id, pkg.store, path.join(directory, pkg.id)),
            catch: (cause) =>
              new ReleaseError({
                message: isStoreBuildChanged(cause)
                  ? `The Web Store no longer serves the reviewed ${name} ${pkg.version}. Review the new build before publishing.`
                  : `Couldn’t verify a fresh ${name} ${pkg.version} install. Check the store and try again.`,
              }),
          })
        : Effect.void,
    { concurrency: 3, discard: true },
  );
});

// Export only the reviewed TitleCat extension tree, independent of the local checkout's branch and edits.
const stageTitlecat = Effect.fn("release.stageTitlecat")(function* (repository: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "panther-titlecat-" });
  const directory = path.join(work, "extension");
  const archive = path.join(work, "extension.tar");
  yield* fs.makeDirectory(directory);
  yield* run("git", [
    "-C",
    repository,
    "archive",
    "--format=tar",
    "--output",
    archive,
    packages.TitleCat.tree,
    "--",
    ".",
    ":(exclude)QUALIA_DOM.md",
  ]);
  yield* run("tar", ["-xf", archive, "-C", directory]);
  yield* checkTitlecat(directory);
  return directory;
});

const expectedWebConnect = `panther-connect-runtime=${PANTHER_CONNECT_URL}`;

/** Every file the packaged app's boot entry requires is inside its app.asar. */
const verifyEntryFiles = Effect.fn("release.verifyEntryFiles")(function* (appPath: string) {
  const path = yield* Path.Path;
  const asar = path.join(appPath, "Contents/Resources/app.asar");
  const files = new Set(
    listPackage(asar, { isPack: false }).map((file) => file.replaceAll("\\", "/")),
  );
  const entry = "/apps/desktop/dist-electron/boot.cjs";
  if (!files.has(entry)) return yield* fail(`The app has no ${entry}.`);
  const slackPreload = "/apps/desktop/dist-electron/slack-overlay-preload.cjs";
  if (!files.has(slackPreload)) return yield* fail(`The app has no ${slackPreload}.`);
  const slackBundle = extractFile(asar, slackPreload.slice(1)).toString("utf8");
  const slackDependencies = [...slackBundle.matchAll(/\brequire\(["']([^"']+)["']\)/g)]
    .map((match) => match[1])
    .filter((name) => name !== "electron");
  if (slackDependencies.length > 0) {
    return yield* fail(`The Slack overlay has unbundled imports: ${slackDependencies.join(", ")}.`);
  }
  const boot = extractFile(asar, entry.slice(1)).toString("utf8");
  const required = [...boot.matchAll(/require\("\.\/([^"]+)"\)/g)].map((match) => match[1]);
  const missing = [
    ...required,
    "work-extension-preload.cjs",
    "titlecat-rows-preload.cjs",
    "granola-sw-preload.cjs",
  ].filter((name) => !files.has(`/apps/desktop/dist-electron/${name}`));
  const webBundles = [...files].filter((file) =>
    /^\/apps\/server\/dist\/client\/assets\/[^/]+\.js$/.test(file),
  );
  if (!webBundles.some((file) => extractFile(asar, file.slice(1)).includes(expectedWebConnect))) {
    return yield* fail("The packaged Panther web client has no stable Connect configuration.");
  }
  const serverBundles = [...files].filter(
    (file) =>
      file.startsWith("/apps/server/dist/") &&
      !file.startsWith("/apps/server/dist/client/") &&
      file.endsWith(".mjs"),
  );
  if (
    !serverBundles.some((file) =>
      extractFile(asar, file.slice(1)).includes(`t3-connect-runtime=${PANTHER_CONNECT_URL}`),
    )
  ) {
    return yield* fail("The packaged Panther server has no stable Connect relay.");
  }
  yield* checkTitlecat(path.join(appPath, "Contents/Resources/panther-titlecat"));
  if (required.length === 0 || missing.length > 0) {
    return yield* fail(
      `The app can't start: its boot entry needs ${missing.join(", ") || "nothing it names"}.`,
    );
  }
});

/** Checks the app exactly as installed copies will receive it: from the update zip. */
const verifyZip = Effect.fn("release.verifyZip")(function* (zipPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unpacked = yield* fs.makeTempDirectoryScoped({ prefix: "panther-verify-" });
  yield* run("ditto", ["-x", "-k", zipPath, unpacked]);
  const app = (yield* fs.readDirectory(unpacked)).find((name) => name.endsWith(".app"));
  if (app === undefined) return yield* fail("The update zip has no .app inside.");
  const appPath = path.join(unpacked, app);
  yield* verifyEntryFiles(appPath);
  yield* run("codesign", ["--verify", "--deep", "--strict", appPath]);
  yield* run("spctl", ["--assess", "--type", "execute", "--verbose", appPath]);
  yield* run("xcrun", ["stapler", "validate", appPath]);
});

const decodeReleaseKeys = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeChromeFeed = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);
const objectTagsJson = Schema.fromJsonString(
  Schema.Struct({
    TagSet: Schema.Array(Schema.Struct({ Key: Schema.String, Value: Schema.String })),
  }),
);

const readStableReleaseVersions = Effect.fn("release.readStableReleaseVersions")(function* (
  bucket: string,
) {
  const [desktopFeed, chromeFeed] = yield* Effect.all(
    [
      aws(["s3", "cp", `s3://${bucket}/mac/latest-mac.yml`, "-", "--only-show-errors"]),
      aws(["s3", "cp", `s3://${bucket}/mac/chrome/latest.json`, "-", "--only-show-errors"]),
    ],
    { concurrency: 2 },
  );
  const chrome = yield* decodeChromeFeed(chromeFeed);
  const desktop = /^version:\s*(\S+)$/m.exec(desktopFeed)?.[1];
  if (!desktop) return yield* fail("Release retention requires a valid desktop feed.");
  return { desktop, chrome: chrome.version };
});

const maintainReleaseRetention = Effect.fn("release.maintainReleaseRetention")(function* (
  bucket: string,
) {
  const versions = yield* readStableReleaseVersions(bucket);
  const objectKeys = yield* aws([
    "s3api",
    "list-objects-v2",
    "--bucket",
    bucket,
    "--prefix",
    "mac/",
    "--query",
    "Contents[].Key",
    "--output",
    "json",
  ]);
  const keys = yield* decodeReleaseKeys(objectKeys);
  const plan = planPantherReleaseRetention(keys, versions);
  if (!plan) return yield* fail("Release retention requires both stable builds to be present.");

  const setEligibility = Effect.fn("release.setExpirationEligibility")(function* (
    key: string,
    expire: boolean,
  ) {
    const target = ["--bucket", bucket, "--key", key];
    const tags = yield* Schema.decodeEffect(objectTagsJson)(
      yield* aws(["s3api", "get-object-tagging", ...target]),
    );
    const previous = tags.TagSet.find((tag) => tag.Key === RELEASE_RETENTION_TAG);
    if (expire ? previous?.Value === "expire" : !previous) return;
    const next = tags.TagSet.filter((tag) => tag.Key !== RELEASE_RETENTION_TAG);
    if (expire) next.push({ Key: RELEASE_RETENTION_TAG, Value: "expire" });
    yield* aws([
      "s3api",
      "put-object-tagging",
      ...target,
      "--tagging",
      yield* Schema.encodeEffect(objectTagsJson)({ TagSet: next }),
    ]);
  });

  yield* Effect.forEach(plan.protected, (key) => setEligibility(key, false), {
    concurrency: 8,
    discard: true,
  });
  const current = yield* readStableReleaseVersions(bucket);
  if (current.desktop !== versions.desktop || current.chrome !== versions.chrome) {
    return yield* fail("The stable feeds changed while checking release retention.");
  }
  yield* Effect.forEach(plan.expire, (key) => setEligibility(key, true), {
    concurrency: 8,
    discard: true,
  });
});

const updatesBucket = Effect.fn("release.updatesBucket")(function* () {
  const bucket = yield* aws([
    "cloudformation",
    "describe-stacks",
    "--stack-name",
    STACK,
    "--query",
    "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue",
    "--output",
    "text",
  ]);
  if (!bucket || bucket === "None") return yield* fail("Could not resolve the update bucket.");
  return bucket;
});

export const publish = Effect.fn("release.publish")(function* (
  outputDir: string,
  files: ReadonlyArray<string>,
  chrome?: { readonly directory: string; readonly archive: string },
) {
  const path = yield* Path.Path;
  const dmg = files.find((name) => name.endsWith(".dmg"));
  if (!dmg) return yield* fail("The release has no Mac installer.");
  const bucket = yield* updatesBucket();
  const upload = (file: string, extra: ReadonlyArray<string> = []) =>
    aws([
      "s3",
      "cp",
      path.join(outputDir, file),
      `s3://${bucket}/mac/${file}`,
      "--only-show-errors",
      ...extra,
    ]);
  // Builds first and the manifest last, so a client that sees the new version can download it.
  for (const file of files.filter((name) => !name.endsWith(".yml"))) yield* upload(file);
  const installer = ["--bucket", bucket, "--key", "mac/Panther-arm64.dmg", "--output", "text"];
  const copied = yield* aws([
    "s3api",
    "copy-object",
    ...installer,
    "--copy-source",
    `${bucket}/mac/${dmg}`,
    "--metadata-directive",
    "REPLACE",
    "--content-type",
    "application/x-apple-diskimage",
    "--cache-control",
    "no-cache",
    "--query",
    "CopyObjectResult.ETag",
  ]);
  const current = yield* aws(["s3api", "head-object", ...installer, "--query", "ETag"]);
  if (!copied || copied === "None" || copied !== current) {
    return yield* fail("The permanent Mac download does not match the new installer.");
  }
  if (chrome) {
    for (const file of [chrome.archive, "latest.json"]) {
      yield* aws([
        "s3",
        "cp",
        path.join(chrome.directory, file),
        `s3://${bucket}/mac/chrome/${file}`,
        "--only-show-errors",
        ...(file === "latest.json"
          ? ["--content-type", "application/json", "--cache-control", "no-cache"]
          : []),
      ]);
    }
  }
  yield* upload("latest-mac.yml", ["--content-type", "text/yaml", "--cache-control", "no-cache"]);
  if (chrome) {
    yield* maintainReleaseRetention(bucket).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("The release is live, but updating S3 release retention failed."),
      ),
    );
  }
});

const decodeWindowsRelease = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      release: Schema.String,
      revision: Schema.String,
      version: Schema.String,
      channel: Schema.Literals(["stable", "preview"]),
      sha256: Schema.String,
    }),
  ),
);

const verifyWindowsRelease = Effect.fn("release.verifyWindowsRelease")(function* (
  directory: string,
  release: string,
  revision: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = yield* decodeWindowsRelease(
    yield* fs.readFileString(path.join(directory, "windows-release.json")),
  );
  const versionPattern =
    windows.channel === "stable"
      ? /^1\.\d{4}\.\d{1,5}$/u
      : /^1\.\d{4}\.\d{1,5}-preview\.\d{8}\.\d+$/u;
  if (
    windows.release !== release ||
    windows.revision !== revision ||
    !versionPattern.test(windows.version)
  ) {
    return yield* fail(
      "The Windows artifact and this release must come from the same revision and release version.",
    );
  }
  const file = `Panther-${windows.version}-x64.exe`;
  const localFile = path.join(directory, file);
  const [sha256] = (yield* read("/usr/bin/shasum", ["-a", "256", localFile])).split(/\s+/u);
  if (sha256 !== windows.sha256)
    return yield* fail("The Windows installer checksum does not match.");
  if (windows.channel === "stable") {
    const feed = yield* fs.readFileString(path.join(directory, "latest.yml"));
    if (
      /^version:\s*(\S+)$/mu.exec(feed)?.[1] !== windows.version ||
      /^path:\s*(\S+)$/mu.exec(feed)?.[1] !== file ||
      /^revision:\s*(\S+)$/mu.exec(feed)?.[1] !== revision ||
      !(yield* fs.exists(`${localFile}.blockmap`))
    )
      return yield* fail("The stable Windows artifact has an invalid or incomplete update feed.");
    const [sha512Hex] = (yield* read("/usr/bin/shasum", ["-a", "512", localFile])).split(/\s+/u);
    if (
      !sha512Hex ||
      Buffer.from(sha512Hex, "hex").toString("base64") !== /^sha512:\s*(\S+)$/mu.exec(feed)?.[1]
    ) {
      return yield* fail("The Windows update feed checksum does not match.");
    }
  }
  return { ...windows, directory, file };
});

const publishWindows = Effect.fn("release.publishWindows")(function* (
  windows: Effect.Success<ReturnType<typeof verifyWindowsRelease>>,
) {
  const path = yield* Path.Path;
  const bucket = yield* updatesBucket();
  const stable = windows.channel === "stable";
  const [stableFeedCount, distributionId] = yield* Effect.all(
    [
      aws([
        "s3api",
        "list-objects-v2",
        "--no-paginate",
        "--bucket",
        bucket,
        "--prefix",
        "windows/latest.yml",
        "--max-keys",
        "1",
        "--query",
        "KeyCount",
        "--output",
        "text",
      ]),
      aws([
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        STACK,
        "--query",
        "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue",
        "--output",
        "text",
      ]),
    ],
    { concurrency: 2 },
  );
  if (!distributionId || distributionId === "None")
    return yield* fail("Could not resolve the update distribution.");
  const metadata = `version=${windows.version},revision=${windows.revision},sha256=${windows.sha256},channel=${windows.channel}`;
  const upload = (file: string, key: string, extra: ReadonlyArray<string> = []) =>
    aws([
      "s3",
      "cp",
      path.join(windows.directory, file),
      `s3://${bucket}/windows/${key}`,
      "--only-show-errors",
      ...extra,
    ]);
  const rootInstaller =
    stable || stableFeedCount === "0" ? "Panther-x64.exe" : "Panther-preview-x64.exe";
  if (stable) {
    yield* upload(windows.file, windows.file, ["--metadata", metadata]);
    yield* upload(`${windows.file}.blockmap`, `${windows.file}.blockmap`);
  }
  yield* upload(windows.file, rootInstaller, [
    "--metadata",
    metadata,
    "--content-type",
    "application/vnd.microsoft.portable-executable",
    "--cache-control",
    "no-cache",
  ]);
  if (stable) {
    yield* upload("latest.yml", "latest.yml", [
      "--content-type",
      "text/yaml",
      "--cache-control",
      "no-cache",
    ]);
  }
  yield* aws([
    "cloudfront",
    "create-invalidation",
    "--distribution-id",
    distributionId,
    "--paths",
    `/windows/${rootInstaller}`,
  ]);
});

const decodeChromeManifest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String,
      key: Schema.optional(Schema.String),
      permissions: Schema.Array(Schema.String),
    }),
  ),
);

const encodeChromeFeed = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String,
      sha256: Schema.String,
      revision: Schema.String,
    }),
  ),
);

const buildChromeExtension = Effect.fn("release.buildChromeExtension")(function* (
  checkout: string,
  macVersion: string,
  revision: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const [, year, monthDay, build] = /^1\.(\d{4})(\d{4})\.(\d+)$/.exec(macVersion) ?? [];
  const version = `1.${year}.${Number(monthDay)}.${build}`;
  if (!isChromeVersion(version)) return yield* fail("Could not assign a Chrome extension version.");
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "panther-chrome-" });
  const built = path.join(directory, "extension");
  yield* run(
    path.join(checkout, "node_modules/.bin/vp"),
    ["run", "--filter", "@t3tools/web", "build:chrome-extension", "--outDir", built],
    {
      cwd: checkout,
      env: { PANTHER_CHROME_VERSION: version, VITE_PANTHER_CONNECT_URL: PANTHER_CONNECT_URL },
    },
  );
  const archive = chromeExtensionArchive(version);
  const zipPath = path.join(directory, archive);
  yield* run("/usr/bin/zip", ["-qr", zipPath, "."], { cwd: built });
  const extracted = path.join(directory, "verify-extension");
  yield* run("ditto", ["-x", "-k", zipPath, extracted]);
  const manifest = yield* decodeChromeManifest(
    yield* fs.readFileString(path.join(extracted, "manifest.json")),
  );
  if (
    manifest.version !== version ||
    manifest.key !== FORK_CHROME_EXTENSION_PUBLIC_KEY ||
    !manifest.permissions.includes("identity") ||
    !(yield* fs.exists(path.join(extracted, "worker.js")))
  ) {
    return yield* fail("The Chrome extension package is missing its release identity or worker.");
  }
  const assets = path.join(extracted, "assets");
  const bundles = (yield* fs.readDirectory(assets)).filter((file) => file.endsWith(".js"));
  const configured = yield* Effect.findFirst(bundles, (file) =>
    fs
      .readFileString(path.join(assets, file))
      .pipe(Effect.map((bundle) => bundle.includes(expectedWebConnect))),
  );
  if (Option.isNone(configured))
    return yield* fail("The Chrome archive has no stable Connect configuration.");
  const info = yield* fs.stat(zipPath);
  if (info.size > BigInt(maxChromeArchiveBytes))
    return yield* fail("The Chrome extension archive is too large.");
  const sha256 = (yield* read("/usr/bin/shasum", ["-a", "256", zipPath])).split(/\s+/, 1)[0];
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256))
    return yield* fail("Could not hash the Chrome extension archive.");
  yield* fs.writeFileString(
    path.join(directory, "latest.json"),
    (yield* encodeChromeFeed({ version, sha256, revision })) + "\n",
  );
  return { directory, archive };
});

const BROWSER_PASSKEYS_ENTITLEMENT = "com.apple.developer.web-browser.public-key-credential";

function extractTeamIdFromProvisioningProfile(rawProfile: string): string | undefined {
  const match =
    /<key>TeamIdentifier<\/key>\s*<array>\s*<string>([A-Z0-9]{10})<\/string>/u.exec(rawProfile) ??
    /<key>com\.apple\.developer\.team-identifier<\/key>\s*<string>([A-Z0-9]{10})<\/string>/u.exec(
      rawProfile,
    );
  return match?.[1];
}

const command = Command.make(
  "panther-release-mac",
  {
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    provisioningProfile: Flag.String("provisioning-profile").pipe(Flag.optional),
    releaseVersion: Flag.String("release-version").pipe(Flag.optional),
    windowsArtifacts: Flag.String("windows-artifacts").pipe(Flag.optional),
    windowsOnly: Flag.Boolean("windows-only").pipe(Flag.withDefault(false)),
  },
  ({ dryRun, provisioningProfile, releaseVersion, windowsArtifacts, windowsOnly }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const hostEnv = yield* HostProcess.Environment;
      const repoRoot = path.resolve(import.meta.dirname, "..");
      const outputDir = path.join(repoRoot, "release", "panther-mac");

      const revision = yield* read("git", ["rev-parse", "HEAD"]);
      if (!/^[a-f0-9]{40}$/.test(revision)) {
        return yield* fail("Could not verify the release revision.");
      }
      if (!dryRun) {
        const upstream = yield* read("git", ["ls-remote", "--heads", "origin", "refs/heads/main"]);
        if (upstream.split(/\s+/u)[0] !== revision) {
          return yield* fail("A Panther release must build the current revision of origin/main.");
        }
      }
      if (windowsOnly) {
        if (Option.isNone(windowsArtifacts) || Option.isNone(releaseVersion)) {
          return yield* fail("--windows-only requires --windows-artifacts and --release-version.");
        }
        const bucket = yield* updatesBucket();
        const macFeed = yield* aws([
          "s3",
          "cp",
          `s3://${bucket}/mac/latest-mac.yml`,
          "-",
          "--only-show-errors",
        ]);
        if (
          /^version:\s*(\S+)$/mu.exec(macFeed)?.[1] !== releaseVersion.value ||
          /^revision:\s*(\S+)$/mu.exec(macFeed)?.[1] !== revision
        )
          return yield* fail(
            "The active macOS release must use the same release version and revision.",
          );
        const windows = yield* verifyWindowsRelease(
          path.resolve(windowsArtifacts.value),
          releaseVersion.value,
          revision,
        );
        if (!dryRun) yield* publishWindows(windows);
        yield* Effect.log(
          `${dryRun ? "Verified" : "Published"} Panther Windows ${windows.version}.`,
        );
        return;
      }

      const rawProfilePath = Option.getOrElse(
        provisioningProfile,
        () => hostEnv.T3CODE_MACOS_PROVISIONING_PROFILE?.trim() ?? "",
      );
      let passkeyEnv: Record<string, string> = { T3CODE_MACOS_PASSKEYS: "off" };
      if (rawProfilePath.length > 0) {
        const resolvedProfilePath = path.resolve(repoRoot, rawProfilePath);
        if (!(yield* fs.exists(resolvedProfilePath))) {
          return yield* fail(`Provisioning profile not found: ${resolvedProfilePath}`);
        }
        const profileContent = yield* fs.readFileString(resolvedProfilePath);
        const teamId =
          hostEnv.T3CODE_APPLE_TEAM_ID?.trim().toUpperCase() ||
          extractTeamIdFromProvisioningProfile(profileContent);
        if (!teamId) {
          return yield* fail(
            "Could not read TeamIdentifier from provisioning profile; pass T3CODE_APPLE_TEAM_ID.",
          );
        }
        if (!profileContent.includes(BROWSER_PASSKEYS_ENTITLEMENT)) {
          yield* Effect.logWarning(
            `Provisioning profile ${resolvedProfilePath} does not include ${BROWSER_PASSKEYS_ENTITLEMENT}; in-app browser passkeys will stay disabled.`,
          );
        }
        passkeyEnv = {
          T3CODE_MACOS_PASSKEYS: "browser-only",
          T3CODE_MACOS_PROVISIONING_PROFILE: resolvedProfilePath,
          T3CODE_APPLE_TEAM_ID: teamId,
        };
      } else {
        yield* Effect.logWarning(
          "No provisioning profile provided (pass --provisioning-profile or T3CODE_MACOS_PROVISIONING_PROFILE); building without native macOS browser passkeys.",
        );
      }

      yield* preflight();
      const version = yield* nextVersion(Option.getOrUndefined(releaseVersion));
      const windows = yield* Option.match(windowsArtifacts, {
        onNone: () => Effect.undefined,
        onSome: (directory) => verifyWindowsRelease(path.resolve(directory), version, revision),
      });
      yield* checkBrowserPackages();
      const extension = yield* stageTitlecat(
        hostEnv.PANTHER_TITLECAT_REPO?.trim() ||
          path.join(yield* HostProcess.HomeDirectory, "tc", "titlecat"),
      );
      const checkout = yield* releaseCheckout(repoRoot, revision);
      yield* Effect.log(
        `Building Panther ${version} for Apple silicon${dryRun ? " (dry run)" : ""}.`,
      );
      yield* run(
        "node",
        [
          path.join(checkout, "scripts/build-desktop-artifact.ts"),
          "--platform",
          "mac",
          "--target",
          "dmg",
          "--arch",
          "arm64",
          "--build-version",
          version,
          "--output-dir",
          outputDir,
          "--signed",
        ],
        {
          cwd: checkout,
          env: {
            // rustup installs to ~/.cargo/bin without touching the shell profile.
            PATH: `${path.join(yield* HostProcess.HomeDirectory, ".cargo/bin")}:${hostEnv.PATH ?? ""}`,
            ...passkeyEnv,
            T3CODE_DESKTOP_UPDATE_URL: FEED_URL,
            T3CODE_RELAY_URL: PANTHER_CONNECT_URL,
            VITE_T3CODE_RELAY_URL: PANTHER_CONNECT_URL,
            VITE_PANTHER_CONNECT_URL: PANTHER_CONNECT_URL,
            PANTHER_TITLECAT_EXTENSION_DIR: extension,
            APPLE_KEYCHAIN_PROFILE: NOTARY_PROFILE,
          },
        },
      );

      const files = (yield* fs.readDirectory(outputDir)).filter(
        (name) => name.includes(version) || name === "latest-mac.yml",
      );
      const zip = files.find((name) => name.endsWith(".zip"));
      if (zip === undefined || !files.includes("latest-mac.yml")) {
        return yield* fail(
          "The build made no update zip and latest-mac.yml, so apps couldn't update.",
        );
      }
      yield* verifyZip(path.join(outputDir, zip));
      const feed = path.join(outputDir, "latest-mac.yml");
      yield* fs.writeFileString(
        feed,
        `${(yield* fs.readFileString(feed)).trimEnd()}\nrevision: ${revision}\n`,
      );
      const chrome = yield* buildChromeExtension(checkout, version, revision);

      if (dryRun) {
        yield* Effect.log(
          `Built, signed and notarized ${version} in ${outputDir}. Nothing uploaded.`,
        );
        return;
      }
      if (windows) yield* publishWindows(windows);
      yield* publish(outputDir, files, chrome);
      yield* Effect.log(
        `Published Panther ${version}. Installed apps pick it up within the hour; new installs: ${FEED_URL}/Panther-arm64.dmg`,
      );
    }).pipe(Effect.scoped),
).pipe(Command.withDescription("Build, sign, notarize and publish Panther for Apple silicon."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Logger.layer([Logger.consolePretty()]),
        NodeServices.layer,
        FetchHttpClient.layer,
      ),
    ),
    NodeRuntime.runMain,
  );
}
