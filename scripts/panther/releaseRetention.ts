export const RELEASE_RETENTION_TAG = "PantherReleaseRetention";

const rollbackCopies = 3;
const macArtifact = /^mac\/Panther-(1\.\d{8}\.\d+)-arm64\.(dmg|zip)(?:\.blockmap)?$/;
const chromeArtifact = /^mac\/chrome\/Panther-Chrome-(1\.\d{4}\.\d{1,4}\.\d+)\.(zip)$/;
const versionOrder = new Intl.Collator("en", { numeric: true });

function planFeed(
  keys: ReadonlyArray<string>,
  pattern: RegExp,
  current: string,
  requiredFiles: ReadonlyArray<string>,
) {
  const builds = new Map<string, { keys: string[]; files: Set<string> }>();
  for (const key of keys) {
    const match = pattern.exec(key);
    if (!match) continue;
    const [, version, file] = match;
    const build = builds.get(version!) ?? { keys: [], files: new Set<string>() };
    build.keys.push(key);
    if (!key.endsWith(".blockmap")) build.files.add(file!);
    builds.set(version!, build);
  }
  const isComplete = (version: string) =>
    requiredFiles.every((file) => builds.get(version)?.files.has(file));
  if (!isComplete(current)) return undefined;
  const older = [...builds.keys()]
    .filter((version) => versionOrder.compare(version, current) < 0)
    .sort((a, b) => versionOrder.compare(b, a));
  const keep = new Set(older.filter(isComplete).slice(0, rollbackCopies));
  return {
    protected: [...builds]
      .filter(([version]) => keep.has(version) || versionOrder.compare(version, current) >= 0)
      .flatMap(([, build]) => build.keys),
    expire: older.filter((version) => !keep.has(version)).flatMap((v) => builds.get(v)!.keys),
  };
}

export function planPantherReleaseRetention(
  keys: ReadonlyArray<string>,
  versions: { readonly desktop: string; readonly chrome: string },
) {
  const desktop = planFeed(keys, macArtifact, versions.desktop, ["dmg", "zip"]);
  const chrome = planFeed(keys, chromeArtifact, versions.chrome, ["zip"]);
  if (!desktop || !chrome) return undefined;
  return {
    protected: [...desktop.protected, ...chrome.protected],
    expire: [...desktop.expire, ...chrome.expire],
  };
}
