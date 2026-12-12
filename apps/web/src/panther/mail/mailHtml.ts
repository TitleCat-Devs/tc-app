import DOMPurify, { type Config, type DOMPurify as Purifier } from "dompurify";

import { htmlMessageRecords } from "../records/messageRecords";
import type { RecordLocator } from "../records/recordLinks";

interface MailHtmlOptions {
  readonly showRemoteImages: boolean;
  readonly inspectRecords?: boolean;
  /** `cid:` references resolved to data URLs. */
  readonly inlineImages: ReadonlyMap<string, string>;
}

export interface PreparedMailHtml {
  readonly srcDoc: string;
  readonly records: ReadonlyArray<RecordLocator>;
  readonly remoteImageCount: number;
  /** False when the sender set no colors, so the reader can render it in the app's own theme. */
  readonly styled: boolean;
}

const MAIL_PURIFY_CONFIG = {
  WHOLE_DOCUMENT: true,
  FORBID_TAGS: [
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "link",
    "meta",
    "base",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "audio",
    "video",
    "source",
    "track",
    "dialog",
  ],
  FORBID_ATTR: ["formaction", "action", "ping", "autofocus", "tabindex"],
  ALLOW_DATA_ATTR: false,
} satisfies Config;

const REMOTE = /^\s*(https?:)?\/\//i;
const QUOTE_SELECTOR = [
  ".gmail_quote",
  "blockquote[type='cite']",
  ".yahoo_quoted",
  "#divRplyFwdMsg",
  "#appendonsend",
].join(",");

let purifier: Purifier | null = null;

function getPurifier() {
  if (purifier) return purifier;
  const instance = DOMPurify(window);
  instance.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  purifier = instance;
  return instance;
}

function foldQuotes(body: HTMLElement) {
  const document = body.ownerDocument;
  const markers = [...body.querySelectorAll<HTMLElement>(QUOTE_SELECTOR)].filter(
    (element) => element.parentElement?.closest(QUOTE_SELECTOR) == null,
  );
  for (const marker of markers) {
    if (!marker.isConnected) continue;
    const details = document.createElement("details");
    details.className = "panther-quote";
    const summary = document.createElement("summary");
    summary.title = "Show trimmed content";
    summary.textContent = "•••";
    details.append(summary);
    marker.before(details);
    // Outlook marks only where the quote starts; everything after it is the quoted message.
    const outlook = marker.id === "divRplyFwdMsg" || marker.id === "appendonsend";
    let node: ChildNode | null = marker;
    while (node) {
      const next: ChildNode | null = outlook ? node.nextSibling : null;
      details.append(node);
      node = next;
    }
  }
}

function hasSenderColors(root: HTMLElement) {
  if (root.querySelector("style")) return true;
  for (const element of root.querySelectorAll<HTMLElement>(
    "[bgcolor],[background],font[color],[style]",
  )) {
    if (element.hasAttribute("bgcolor") || element.hasAttribute("background")) return true;
    if (element.tagName === "FONT" && element.hasAttribute("color")) return true;
    if (
      /(^|;)\s*(color|background(-color|-image)?)\s*:/i.test(element.getAttribute("style") ?? "")
    ) {
      return true;
    }
  }
  return false;
}

const BASE_CSS = `
html,body{margin:0;padding:0}
body{font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere;padding:1px 0}
img{max-width:100%;height:auto}
pre{white-space:pre-wrap}
a{color:#1a73e8}
details.panther-quote>summary{display:inline-block;list-style:none;cursor:pointer;padding:0 6px;border-radius:6px;background:rgba(127,127,127,.18);color:inherit;font-size:11px;line-height:14px;letter-spacing:1px;user-select:none}
details.panther-quote>summary::-webkit-details-marker{display:none}
details.panther-quote[open]>summary{margin-bottom:8px}
`;

/**
 * Sanitizes an email body and wraps it in a document for a script-less sandboxed iframe. The
 * CSP is the real guard for remote content (it also covers CSS `url()`); removing `src` only
 * avoids broken-image placeholders.
 */
export function prepareMailHtml(html: string, options: MailHtmlOptions): PreparedMailHtml {
  const sanitized = getPurifier().sanitize(html, { ...MAIL_PURIFY_CONFIG, RETURN_DOM: true });
  const root = sanitized instanceof HTMLElement ? sanitized : document.createElement("html");
  const body = root.querySelector("body") ?? root;
  let remoteImageCount = 0;

  for (const image of root.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    if (/^cid:/i.test(src)) {
      const inline = options.inlineImages.get(
        decodeURIComponent(src.slice(4)).replace(/^<|>$/g, ""),
      );
      if (inline) image.setAttribute("src", inline);
      else image.removeAttribute("src");
      continue;
    }
    const remote = REMOTE.test(src) || REMOTE.test(image.getAttribute("srcset") ?? "");
    if (!remote) continue;
    remoteImageCount++;
    if (!options.showRemoteImages) {
      image.removeAttribute("src");
      image.removeAttribute("srcset");
    }
  }
  for (const element of root.querySelectorAll("[background]")) {
    if (!REMOTE.test(element.getAttribute("background") ?? "")) continue;
    remoteImageCount++;
    if (!options.showRemoteImages) element.removeAttribute("background");
  }
  for (const element of root.querySelectorAll("[style]")) {
    if (/url\(\s*['"]?\s*(https?:)?\/\//i.test(element.getAttribute("style") ?? "")) {
      remoteImageCount++;
    }
  }

  const styled = hasSenderColors(root);
  const headStyles = body === root ? [] : [...root.querySelectorAll("head style")];
  const styles = headStyles.map((style) => style.outerHTML).join("");
  foldQuotes(body);

  const imageSources = options.showRemoteImages ? "data: https: http:" : "data:";
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src ${imageSources}; font-src data:`;
  const themeCss = styled
    ? "html{color-scheme:light;background:#fff;color:#202124}body{padding:12px 16px}"
    : "html{color-scheme:light dark;background:transparent}";
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${BASE_CSS}${themeCss}</style>${styles}</head><body>${body.innerHTML}</body></html>`;
  const records = options.inspectRecords && /titlecat/i.test(html) ? htmlMessageRecords(body) : [];
  return { srcDoc, remoteImageCount, styled, records };
}
