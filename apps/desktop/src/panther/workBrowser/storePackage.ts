// oxlint-disable effecttsgo/node-builtin-import -- Install approved CRX files with the system archive tool in the Mac app's private directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";

interface StorePackage {
  crx: string;
  unpacked: string;
  manifestKey?: string;
}

const maxSize = 32 * 1024 * 1024;
const installing = new Map<string, Promise<void>>();

const download = Effect.fn("panther.downloadExtension")(function* (id: string) {
  const update = new URL("https://clients2.google.com/service/update2/crx");
  update.searchParams.set("response", "redirect");
  update.searchParams.set("prodversion", "152.0.0.0");
  update.searchParams.set("acceptformat", "crx3");
  update.searchParams.set("x", "id=" + id + "&uc");
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const redirect = yield* client.get(update).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "omit",
      redirect: "manual",
    }),
  );
  const location = redirect.headers.location;
  if (!location || ![302, 307].includes(redirect.status))
    return yield* Effect.fail("Store unavailable");
  const source = URL.parse(location);
  if (
    source?.origin !== "https://clients2.googleusercontent.com" ||
    !source.pathname.startsWith("/crx/")
  )
    return yield* Effect.fail("Unexpected extension source");
  const response = yield* client.get(source).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "omit",
      redirect: "error",
    }),
  );
  if (response.status !== 200) return yield* Effect.fail("Extension download failed");
  const chunks: Uint8Array[] = [];
  let size = 0;
  yield* Stream.runForEach(response.stream, (chunk) => {
    size += chunk.length;
    if (size > maxSize) return Effect.fail("Extension is too large");
    chunks.push(chunk);
    return Effect.void;
  });
  return Buffer.concat(chunks, size);
});

async function fetchPackage(id: string, expected: string) {
  const crx = await Effect.runPromise(
    download(id).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.scoped,
      Effect.provide(FetchHttpClient.layer),
      Effect.timeout("15 seconds"),
    ),
  );
  // Only an exact, pre-reviewed CRX may reach the Mac archive tool.
  if (
    NodeCrypto.createHash("sha256").update(crx).digest("hex") !== expected ||
    crx.toString("ascii", 0, 4) !== "Cr24" ||
    crx.readUInt32LE(4) !== 3
  )
    throw new Error("Unapproved extension build");
  return crx.subarray(12 + crx.readUInt32LE(8));
}

async function install(id: string, pkg: StorePackage, directory: string) {
  const archive = await fetchPackage(id, pkg.crx);
  await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true, mode: 0o700 });
  const staging = await NodeFSP.mkdtemp(directory + "-");
  try {
    const zip = NodePath.join(staging, "package.zip");
    const unpacked = NodePath.join(staging, "extension");
    await NodeFSP.writeFile(zip, archive, { mode: 0o600 });
    await NodeUtil.promisify(NodeChildProcess.execFile)(
      "/usr/bin/ditto",
      ["-x", "-k", zip, unpacked],
      {
        env: {},
        timeout: 10_000,
      },
    );
    await NodeFSP.rm(NodePath.join(unpacked, "_metadata"), { recursive: true, force: true });
    if (pkg.manifestKey) {
      const file = NodePath.join(unpacked, "manifest.json");
      const manifest: Record<string, unknown> = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      await NodeFSP.writeFile(file, JSON.stringify({ ...manifest, key: pkg.manifestKey }));
    }
    if ((await packageDigest(unpacked)) !== pkg.unpacked)
      throw new Error("Extension verification failed");
    await NodeFSP.rename(unpacked, directory);
  } finally {
    await NodeFSP.rm(staging, { recursive: true, force: true });
  }
}

export function installStorePackage(id: string, pkg: StorePackage, directory: string) {
  const current = installing.get(directory);
  if (current) return current;
  const pending = install(id, pkg, directory).finally(() => installing.delete(directory));
  installing.set(directory, pending);
  return pending;
}

// Unpacked extensions can claim any ID with a public manifest key. Pin the code as well.
export async function packageDigest(directory: string, fromChrome = false) {
  const hash = NodeCrypto.createHash("sha256");
  if (!(await NodeFSP.lstat(directory)).isDirectory()) return null;
  let bytes = 0;
  async function visit(root: string): Promise<string[]> {
    const names: string[] = [];
    for (const entry of await NodeFSP.readdir(NodePath.join(directory, root), {
      withFileTypes: true,
    })) {
      if (fromChrome && !root && entry.name === "_metadata") continue;
      const relative = NodePath.join(root, entry.name);
      if (entry.isFile()) names.push(relative);
      else if (entry.isDirectory()) names.push(...(await visit(relative)));
      else throw new Error("Unsupported extension file");
    }
    return names;
  }
  for (const name of (await visit("")).toSorted()) {
    const file = NodePath.join(directory, name);
    const stat = await NodeFSP.lstat(file);
    bytes += stat.size;
    if (!stat.isFile() || bytes > 64 * 1024 * 1024) return null;
    hash.update(name + "\0" + stat.size + "\0");
    hash.update(await NodeFSP.readFile(file));
  }
  return hash.digest("hex");
}
