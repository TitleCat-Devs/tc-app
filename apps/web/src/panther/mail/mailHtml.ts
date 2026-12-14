import DOMPurify, { type Config, type DOMPurify as Purifier } from "dompurify";
import { find } from "linkifyjs";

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
  readonly hasContent: boolean;
  readonly records: ReadonlyArray<RecordLocator>;
  readonly remoteImageCount: number;
  readonly contentIds: ReadonlySet<string>;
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

function mailHref(raw: string) {
  const href = raw.startsWith("//") ? "https:" + raw : raw;
  const url = URL.parse(href);
  if (!url || url.username || url.password) return null;
  return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol) ? href : null;
}

export function mailLinks(text: string) {
  if (!/[.:@]/.test(text)) return [];
  return find(text, { defaultProtocol: "https" }).filter((link) => mailHref(link.href));
}

function linkifyBody(body: HTMLElement) {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && !node.parentElement?.closest("a,style,code,svg,math,template")) {
      nodes.push(node);
    }
  }
  for (const node of nodes) {
    const text = node.data;
    const links = mailLinks(text);
    if (!links.length) continue;
    const fragment = doc.createDocumentFragment();
    let offset = 0;
    for (const link of links) {
      const anchor = doc.createElement("a");
      anchor.setAttribute("href", link.href);
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = link.value;
      fragment.append(text.slice(offset, link.start), anchor);
      offset = link.end;
    }
    fragment.append(text.slice(offset));
    node.replaceWith(fragment);
  }
}

function imageContentId(src: string) {
  const id = src.slice(4);
  try {
    return decodeURIComponent(id).replace(/^<|>$/g, "");
  } catch {
    return id;
  }
}

function getPurifier() {
  if (purifier) return purifier;
  const instance = DOMPurify(window);
  instance.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      const raw = node.getAttribute("href")?.trim();
      let href = raw && mailHref(raw);
      if (raw && !href && !raw.includes(":")) {
        const [candidate] = mailLinks(raw);
        if (candidate?.value === raw) href = candidate.href;
      }
      if (href) node.setAttribute("href", href);
      else node.removeAttribute("href");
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
  if (root.querySelector("style,body[text]")) return true;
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
html,body{margin:0;padding:0;height:auto!important;min-height:0!important}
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
  const contentIds = new Set<string>();

  for (const image of root.querySelectorAll("img")) {
    const src = image.getAttribute("src")?.trim() ?? "";
    const srcset = image.getAttribute("srcset") ?? "";
    const remoteSet = /(?:^|[\s,])(?:https?:)?\/\//i.test(srcset);
    if (remoteSet && !options.showRemoteImages) image.removeAttribute("srcset");
    const remote = REMOTE.test(src);
    if (remote || remoteSet) remoteImageCount++;
    if (/^cid:/i.test(src)) {
      const id = imageContentId(src);
      contentIds.add(id);
      const inline = options.inlineImages.get(id);
      if (inline) image.setAttribute("src", inline);
      else image.removeAttribute("src");
    } else if (remote && !options.showRemoteImages) {
      image.removeAttribute("src");
    } else if (src.startsWith("//")) {
      image.setAttribute("src", "https:" + src);
    }
  }
  for (const element of root.querySelectorAll("[background]")) {
    if (!REMOTE.test(element.getAttribute("background") ?? "")) continue;
    remoteImageCount++;
    if (!options.showRemoteImages) element.removeAttribute("background");
  }
  for (const element of root.querySelectorAll("style,[style]")) {
    const css = element.tagName === "STYLE" ? element.textContent : element.getAttribute("style");
    if (/url\(\s*['"]?\s*(https?:)?\/\//i.test(css ?? "")) {
      remoteImageCount++;
    }
  }

  const styled = hasSenderColors(root);
  const headStyles = body === root ? [] : [...root.querySelectorAll("head style")];
  const styles = headStyles.map((style) => style.outerHTML).join("");
  const hasContent = Boolean(
    remoteImageCount || body.querySelector("img,svg,math") || body.textContent?.trim(),
  );
  foldQuotes(body);
  linkifyBody(body);

  const imageSources = options.showRemoteImages ? "data: https: http:" : "data:";
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src ${imageSources}; font-src data:`;
  const themeCss = styled
    ? "html{color-scheme:light;background:#fff;color:#202124}body{padding:12px 16px}"
    : "html{color-scheme:light dark;background:transparent}";
  const content = body === root ? `<body>${body.innerHTML}</body>` : body.outerHTML;
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>${BASE_CSS}${themeCss}</style>${styles}</head>${content}</html>`;
  const records = options.inspectRecords && /titlecat/i.test(html) ? htmlMessageRecords(body) : [];
  return { srcDoc, hasContent, remoteImageCount, contentIds, styled, records };
}
