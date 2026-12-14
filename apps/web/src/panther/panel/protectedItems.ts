import { hexToBytes } from "@noble/hashes/utils.js";

export interface SealedItem {
  readonly key: CryptoKey | string;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly content: ArrayBuffer;
}

const encoder = new TextEncoder();
const cipher = "AES-GCM";

async function material(stored?: SealedItem) {
  const bridge = window.desktopBridge;
  if (bridge) {
    if (!bridge.pantherDraftKey || (stored && typeof stored.key !== "string")) return;
    const wrapped = stored && typeof stored.key === "string" ? stored.key : undefined;
    const pair = await bridge.pantherDraftKey(wrapped);
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(hexToBytes(pair.key)),
      cipher,
      false,
      ["encrypt", "decrypt"],
    );
    return { key, save: pair.wrapped };
  }
  const key = stored
    ? stored.key
    : await crypto.subtle.generateKey({ name: cipher, length: 256 }, false, ["encrypt", "decrypt"]);
  if (!(key instanceof CryptoKey) || key.extractable) return;
  return { key, save: key };
}

export async function sealItem(scope: string, value: unknown): Promise<SealedItem | undefined> {
  const keys = await material();
  if (!keys) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const content = await crypto.subtle.encrypt(
    { name: cipher, iv, additionalData: encoder.encode(scope) },
    keys.key,
    encoder.encode(JSON.stringify(value)),
  );
  return { key: keys.save, iv, content };
}

export async function openItem(scope: string, sealed: SealedItem): Promise<unknown> {
  const keys = await material(sealed);
  if (!keys) return;
  const content = await crypto.subtle.decrypt(
    { name: cipher, iv: sealed.iv, additionalData: encoder.encode(scope) },
    keys.key,
    sealed.content,
  );
  return JSON.parse(new TextDecoder().decode(content));
}
