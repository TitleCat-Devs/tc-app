import {
  composerRecordLinks,
  parseTitlecatRecordUrl,
  recordId,
  type RecordLocator,
} from "./recordLinks";

const MAX_LINKS = 5;

function collectRecords() {
  const found = new Map<string, RecordLocator>();
  const add = (record: RecordLocator | null) => {
    if (record && found.size < MAX_LINKS) found.set(recordId(record), record);
  };
  return {
    addUrl: (url: string) => add(parseTitlecatRecordUrl(url)),
    addText(text: string) {
      for (const { locator, hasUrl } of composerRecordLinks(text)) {
        if (hasUrl) add(locator);
      }
    },
    full: () => found.size >= MAX_LINKS,
    records: () => [...found.values()],
  };
}

export function messageRecords(text?: string | null, sourceUrl?: string | null) {
  if (!sourceUrl && !text?.includes("://")) return [];
  const found = collectRecords();
  if (sourceUrl) found.addUrl(sourceUrl);
  if (text) found.addText(text);
  return found.records();
}

// Inspect the sanitized, detached mail body only. An anchor's actual destination takes priority
// over its caption, which can display a different URL. Never inspect image sources or quoted mail.
export function htmlMessageRecords(body: HTMLElement) {
  const found = collectRecords();
  const walker = body.ownerDocument.createTreeWalker(
    body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (found.full()) return NodeFilter.FILTER_REJECT;
        if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
        if (
          node.matches(
            "details,blockquote,style,script,noscript,template,svg,math,[hidden],[aria-hidden=true]",
          ) ||
          (node instanceof HTMLElement &&
            (node.style.display === "none" || node.style.visibility === "hidden"))
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        if (node.tagName === "A") {
          const href = node.getAttribute("href");
          if (href && node.textContent?.trim()) found.addUrl(href);
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      },
    },
  );
  while (!found.full() && walker.nextNode()) {
    const text = walker.currentNode.nodeValue;
    if (text && /titlecat/i.test(text)) found.addText(text);
  }
  return found.records();
}
