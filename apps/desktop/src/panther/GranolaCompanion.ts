// oxlint-disable effecttsgo/node-builtin-import -- Chrome stores the installed companion and its native messaging manifest as local files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Session } from "electron";
import { bridgeNativeMessaging } from "./NativeMessaging.ts";

const EXTENSION_ID = "opaadbjlebbbnmjjgdmdllingedoleml";
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const NATIVE_HOST = "com.granola.app";

/** Chromium browsers, under ~/Library/Application Support, whose profiles may hold the companion. */
const BROWSER_ROOTS = [
  "Google/Chrome",
  "Arc/User Data",
  "BraveSoftware/Brave-Browser",
  "Microsoft Edge",
  "Chromium",
];

interface InstalledCompanion {
  readonly directory: string;
  readonly version: string;
}

const compareVersions = (left: string, right: string): number => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const listDirectory = (directory: string) => NodeFSP.readdir(directory).catch(() => []);

/** The newest copy of the companion any browser profile installed from the Chrome Web Store. */
async function findCompanion(supportDirectory: string): Promise<InstalledCompanion | null> {
  const found: Array<InstalledCompanion> = [];
  for (const root of BROWSER_ROOTS) {
    const browserDirectory = NodePath.join(supportDirectory, root);
    for (const profile of await listDirectory(browserDirectory)) {
      const extensionDirectory = NodePath.join(
        browserDirectory,
        profile,
        "Extensions",
        EXTENSION_ID,
      );
      for (const folder of await listDirectory(extensionDirectory)) {
        // Chrome names each version's folder "<version>_<n>".
        found.push({
          directory: NodePath.join(extensionDirectory, folder),
          version: folder.replace(/_\d+$/, ""),
        });
      }
    }
  }
  return found.toSorted((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/** The relay to the Granola app, from the native messaging manifest Granola registers. */
async function findNativeHost(supportDirectory: string): Promise<string | null> {
  for (const root of BROWSER_ROOTS) {
    const manifestPath = NodePath.join(
      supportDirectory,
      root,
      "NativeMessagingHosts",
      `${NATIVE_HOST}.json`,
    );
    const manifest: unknown = await NodeFSP.readFile(manifestPath, "utf8").then(
      (text) => JSON.parse(text),
      () => null,
    );
    if (
      typeof manifest === "object" &&
      manifest !== null &&
      "path" in manifest &&
      typeof manifest.path === "string" &&
      "allowed_origins" in manifest &&
      Array.isArray(manifest.allowed_origins) &&
      manifest.allowed_origins.includes(EXTENSION_ORIGIN)
    ) {
      return manifest.path;
    }
  }
  return null;
}

/**
 * Loads Granola's browser companion into a session, taken from a Chromium browser that installed
 * it, and connects it to the Granola app. Returns the loaded version, or null when Granola or its
 * companion isn't installed. macOS only: that is where these paths and the relay live.
 */
export async function installGranolaCompanion(
  session: Session,
  options: {
    readonly homeDirectory: string;
    readonly extensionsDirectory: string;
    readonly serviceWorkerPreloadPath: string;
  },
): Promise<string | null> {
  const supportDirectory = NodePath.join(options.homeDirectory, "Library", "Application Support");
  const [companion, hostPath] = await Promise.all([
    findCompanion(supportDirectory),
    findNativeHost(supportDirectory),
  ]);
  if (companion === null || hostPath === null) return null;
  // A copy, since the browser deletes a version's folder when it updates. Chromium refuses to
  // load an unpacked extension holding the store's "_metadata" signatures.
  const directory = NodePath.join(options.extensionsDirectory, `granola-${companion.version}`);
  await NodeFSP.cp(companion.directory, directory, {
    recursive: true,
    force: true,
    filter: (source) => NodePath.basename(source) !== "_metadata",
  });
  session.registerPreloadScript({
    type: "service-worker",
    filePath: options.serviceWorkerPreloadPath,
    matches: [`${EXTENSION_ORIGIN}*`],
  });
  bridgeNativeMessaging(session, EXTENSION_ORIGIN, NATIVE_HOST, hostPath);
  const extension = await session.extensions.loadExtension(directory);
  return extension.version;
}
