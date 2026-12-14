import { webAddress } from "./policy.ts";

// A download that opens in a new tab aborts main-frame navigation before
// will-download. The browser must still have its verified, visible opener.
export function downloadSource(pageUrl: string, url: string, visible: boolean, hasOpener: boolean) {
  const page = webAddress(pageUrl);
  const file = webAddress(url);
  if (!page) return !pageUrl && hasOpener ? file : null;
  if (!visible) return null;
  if (file) return file;
  return url.startsWith("blob:") && URL.parse(url)?.origin === page.origin ? page : null;
}
