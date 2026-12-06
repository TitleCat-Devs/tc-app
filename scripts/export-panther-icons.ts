#!/usr/bin/env node
// Renders every tracked app icon from assets/panther/panther-source-1024.png. Panther replaces
// T3's Icon Composer projects, so this overwrites the files listed in scripts/lib/brand-assets.ts.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import sharp from "sharp";

import { BRAND_ASSET_PATHS, DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "./lib/brand-assets.ts";

// Opaque tile inside the generated source, squared around its centre.
const TILE = { left: 89, top: 93, width: 841, height: 841 };
const CORNER_FILL = "#05080f";

async function renderIcons(source: string) {
  const tile = await sharp(source).extract(TILE).png().toBuffer();
  const sized = (size: number) => sharp(tile).resize(size, size).png().toBuffer();

  async function macIcon(): Promise<Buffer> {
    const body = await sized(824);
    const shadow = await sharp(body)
      .ensureAlpha()
      .linear([0, 0, 0, 0.35], [0, 0, 0, 0])
      .blur(14)
      .png()
      .toBuffer();
    return sharp({
      create: {
        width: 1024,
        height: 1024,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        { input: shadow, left: 100, top: 110 },
        { input: body, left: 100, top: 100 },
      ])
      .png()
      .toBuffer();
  }

  const fullBleed = (size: number) =>
    sharp(tile).resize(size, size).flatten({ background: CORNER_FILL }).png().toBuffer();

  async function ico(sizes: readonly number[]): Promise<Buffer> {
    const images = await Promise.all(sizes.map((size) => sized(size)));
    const header = Buffer.alloc(6 + 16 * images.length);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    images.forEach((image, index) => {
      const size = sizes[index]!;
      const entry = 6 + index * 16;
      header.writeUInt8(size >= 256 ? 0 : size, entry);
      header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
      header.writeUInt16LE(1, entry + 4);
      header.writeUInt16LE(32, entry + 6);
      header.writeUInt32LE(image.length, entry + 8);
      header.writeUInt32LE(offset, entry + 12);
      offset += image.length;
    });
    return Buffer.concat([header, ...images]);
  }

  const mac = await macIcon();
  const outputs: Record<string, Promise<Buffer> | Buffer> = {};
  for (const [key, relativePath] of Object.entries(BRAND_ASSET_PATHS)) {
    if (key.endsWith("IconComposerProject")) continue;
    if (key.endsWith("IosIconPng")) outputs[relativePath] = fullBleed(1024);
    else if (key.endsWith("MacIconPng") || key === "developmentDesktopIconPng")
      outputs[relativePath] = mac;
    else if (key.endsWith("UniversalIconPng") || key.endsWith("LinuxIconPng"))
      outputs[relativePath] = sized(1024);
    else if (key.endsWith("WindowsIconIco"))
      outputs[relativePath] = ico([16, 24, 32, 48, 64, 128, 256]);
    else if (key.endsWith("WebFaviconIco")) outputs[relativePath] = ico([16, 32, 48]);
    else if (key.endsWith("WebFavicon16Png")) outputs[relativePath] = sized(16);
    else if (key.endsWith("WebFavicon32Png")) outputs[relativePath] = sized(32);
    else if (key.endsWith("WebAppleTouchIconPng")) outputs[relativePath] = fullBleed(180);
    else if (key.endsWith("WebIcon192Png")) outputs[relativePath] = sized(192);
    else if (key.endsWith("WebIcon512Png")) outputs[relativePath] = sized(512);
    else throw new Error(`No Panther rendering rule for ${key}`);
  }

  const files = new Map<string, Buffer>();
  for (const [relativePath, buffer] of Object.entries(outputs))
    files.set(relativePath, await buffer);
  for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    files.set(override.targetRelativePath, files.get(override.sourceRelativePath)!);
  }
  files.set("apps/web/src/panther/panther-mark-64.png", await sized(64));
  return files;
}

const exportPantherIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const files = yield* Effect.promise(() =>
    renderIcons(path.join(repoRoot, "assets/panther/panther-source-1024.png")),
  );
  for (const [relativePath, buffer] of files) {
    const target = path.join(repoRoot, relativePath);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFile(target, buffer);
  }
  yield* Effect.log(`Wrote ${files.size} icon files.`);
});

if (import.meta.main) {
  exportPantherIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
