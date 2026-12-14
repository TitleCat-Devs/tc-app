import DOMPurify from "dompurify";

interface Body {
  readonly text: string;
  readonly html?: string | undefined;
}

const SIGNATURE = ".gmail_signature";
const QUOTE = ".gmail_quote";
const BLOCK = /^(DIV|P|LI|PRE|TR|H[1-6]|BLOCKQUOTE|HR|UL|OL|TABLE)$/;
const STYLES = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "text-decoration",
  "text-align",
  "vertical-align",
  "line-height",
  "letter-spacing",
  "padding",
  "margin",
  "border",
  "border-collapse",
  "width",
  "height",
  "max-width",
  "white-space",
];

export function mailLink(value: string) {
  const url = value.trim();
  if (/^mailto:[^\s?@<>]+@[^\s?@<>]+\.[^\s?@<>]+$/i.test(url) && !/%0[ad]/i.test(url)) return url;
  if (!/^https?:\/\//i.test(url) || /[\s\\]/.test(url)) return null;
  const parsed = URL.parse(url);
  return parsed && !parsed.username && !parsed.password ? url : null;
}

function photoSource(src: string) {
  if (/^cid:[^\s<>"\\]+$/i.test(src)) return `cid:${src.slice(4)}`;
  if (/^data:image\/[a-z\d.+-]+;base64,[a-z\d+/=\s]+$/i.test(src)) return src;
  return /^https?:/i.test(src) ? mailLink(src) : null;
}

// A template is inert even while parsing. Keep all untrusted sources out of the live document,
// including the logo URLs that Gmail puts in signatures.
function mailRoot(html: string, fromEditor = false) {
  const template = document.createElement("template");
  template.innerHTML = html;
  if (fromEditor) {
    for (const image of template.content.querySelectorAll("img")) {
      image.setAttribute("src", image.dataset.mailImage ?? "");
    }
  }
  const clean = DOMPurify.sanitize(template.content, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "div",
      "p",
      "span",
      "a",
      "br",
      "img",
      "strong",
      "b",
      "i",
      "em",
      "u",
      "s",
      "sub",
      "sup",
      "font",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
      "hr",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "table",
      "thead",
      "tbody",
      "tr",
      "td",
      "th",
    ],
    ALLOWED_ATTR: [
      "href",
      "src",
      "alt",
      "dir",
      "class",
      "style",
      "width",
      "height",
      "colspan",
      "rowspan",
      "align",
      "valign",
      "border",
      "cellspacing",
      "cellpadding",
      "face",
      "color",
      "size",
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  const root = template.content.ownerDocument.createElement("div");
  root.append(clean);
  for (const node of root.querySelectorAll<HTMLElement>("*")) {
    if (node.hasAttribute("class")) {
      for (const name of Array.from(node.classList)) {
        if (!["gmail_signature", "gmail_quote", "gmail_attr"].includes(name))
          node.classList.remove(name);
      }
      if (!node.className) node.removeAttribute("class");
      if (node.matches(SIGNATURE)) node.setAttribute("data-smartmail", "gmail_signature");
    }
    if (node.hasAttribute("style")) {
      const safe = STYLES.map((key) => [key, node.style.getPropertyValue(key)] as const);
      node.removeAttribute("style");
      for (const [key, value] of safe) {
        if (value && !/^initial$|url\(|var\(|\\/i.test(value)) node.style.setProperty(key, value);
      }
    }
    if (node.hasAttribute("href")) {
      const href = node.tagName === "A" && mailLink(node.getAttribute("href") ?? "");
      if (href) node.setAttribute("href", href);
      else node.removeAttribute("href");
    }
    if (node.tagName !== "IMG") {
      node.removeAttribute("src");
      continue;
    }
    const src = photoSource(node.getAttribute("src") ?? "");
    if (src) node.setAttribute("src", src);
    else node.replaceWith(node.getAttribute("alt") ?? "");
  }
  return root;
}

export function previewMailHtml(html: string) {
  const root = mailRoot(html);
  for (const image of root.querySelectorAll("img")) {
    const src = image.getAttribute("src")!;
    image.removeAttribute("src");
    image.dataset.mailImage = src;
    if (/^https?:/i.test(src)) image.title = "Remote image hidden";
    else if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src)) image.setAttribute("src", src);
  }
  for (const link of root.querySelectorAll("a[href]")) {
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  return root.innerHTML;
}

function plain(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replaceAll("\u00a0", " ");
  if (node.nodeName === "BR") return "\n";
  if (node instanceof HTMLImageElement) return `[${node.alt || "Photo"}]`;
  let result = "";
  let previousBlock = false;
  for (const child of node.childNodes) {
    const block = BLOCK.test(child.nodeName);
    if ((block || previousBlock) && result && !result.endsWith("\n")) result += "\n";
    result += plain(child);
    previousBlock = block;
  }
  if (node instanceof HTMLAnchorElement) {
    const href = node.getAttribute("href");
    if (href && result !== href && result !== href.replace(/^mailto:/i, "")) {
      return result ? `${result} <${href}>` : href;
    }
  }
  return result;
}

function read(root: HTMLElement) {
  return { text: plain(root), html: root.innerHTML || undefined };
}

function photoIds(root: ParentNode) {
  const ids = new Set<string>();
  for (const image of root.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    if (/^cid:/i.test(src)) ids.add(src.slice(4));
  }
  return ids;
}

export function inlinePhotoIds(html: string | null | undefined) {
  if (!html || !/<img/i.test(html)) return new Set<string>();
  const template = document.createElement("template");
  template.innerHTML = html;
  return photoIds(template.content);
}

export function draftBody(html: string | null, text: string) {
  if (!html) return { text, html: undefined };
  const root = mailRoot(html);
  if (root.firstChild && root.firstChild === root.querySelector(SIGNATURE)) ensureWritingLine(root);
  const clean = read(root);
  return clean.html && (clean.text.trim() || root.querySelector("img"))
    ? clean
    : { text, html: undefined };
}

export function splitDraftQuote(html: string | undefined) {
  if (!html?.includes("gmail_quote")) return;
  const template = document.createElement("template");
  template.innerHTML = html;
  const marker = template.content.lastElementChild;
  if (
    !marker?.matches(QUOTE) ||
    marker.nextSibling?.textContent?.trim() ||
    marker.textContent?.trimStart().startsWith("---------- Forwarded message ---------")
  )
    return;
  const quoted = marker.outerHTML;
  marker.remove();
  return { body: template.innerHTML, quoted };
}

export function editedBody(editor: HTMLElement, quoteHtml?: string) {
  const root = mailRoot(editor.innerHTML, true);
  if (quoteHtml) root.append(...mailRoot(quoteHtml).childNodes);
  return { ...read(root), ids: photoIds(root) };
}

function quotedTail(text: string, quote?: string) {
  if (quote && text.endsWith(quote)) return quote;
  const forward = text.search(/\r?\n\r?\n---------- Forwarded message ---------\r?\nFrom: /);
  return forward < 0 ? "" : text.slice(forward);
}

function lines(text: string) {
  const fragment = document.createDocumentFragment();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (index) fragment.append(document.createElement("br"));
    if (line) fragment.append(line);
  }
  return fragment;
}

export function textFragment(text: string, quote?: string) {
  const quoted = quotedTail(text, quote);
  const fragment = lines(text.slice(0, text.length - quoted.length));
  if (quoted) {
    const marker = document.createElement("span");
    marker.className = "gmail_quote";
    marker.append(lines(quoted));
    fragment.append(marker);
  }
  return fragment;
}

function authoredSignature(root: HTMLElement) {
  return Array.from(root.querySelectorAll(SIGNATURE)).find((node) => !node.closest(QUOTE));
}

function ensureWritingLine(root: HTMLElement) {
  const line = root.ownerDocument.createElement("div");
  line.append(root.ownerDocument.createElement("br"));
  root.prepend(line);
}

export function hasMailSignature(html: string | undefined) {
  return !!html && html.includes("gmail_signature") && !!authoredSignature(mailRoot(html));
}

export function changeSignature(body: Body, html: string | null, quote?: string) {
  const root = mailRoot(body.html ?? "");
  if (!body.html) root.append(textFragment(body.text, quote));
  const previous = authoredSignature(root);
  if (!html) {
    previous?.remove();
  } else {
    const signature = mailRoot(html);
    signature.className = "gmail_signature";
    signature.setAttribute("data-smartmail", "gmail_signature");
    for (const nested of signature.querySelectorAll(SIGNATURE)) {
      nested.removeAttribute("class");
      nested.removeAttribute("data-smartmail");
    }
    if (previous) previous.replaceWith(signature);
    else {
      const before = root.querySelector(QUOTE);
      if (before) before.before(signature);
      else root.append(signature);
    }
    if (root.firstChild === signature) ensureWritingLine(root);
  }
  return read(root);
}

export function changeQuote(body: Body, quote: string, remove: boolean) {
  if (!body.html) return { text: remove ? body.text.slice(0, -quote.length) : body.text + quote };
  const root = mailRoot(body.html);
  if (remove) {
    const marker = root.querySelector(QUOTE);
    if (marker && plain(marker) === quote) marker.remove();
  } else {
    root.append(textFragment(quote, quote));
  }
  return read(root);
}

function writingParts(html: string) {
  const root = mailRoot(html);
  const preserved = Array.from(root.querySelectorAll(`${SIGNATURE}, ${QUOTE}`)).filter(
    (node) => !node.parentElement?.closest(`${SIGNATURE}, ${QUOTE}`),
  );
  for (const node of preserved) node.remove();
  return { root, preserved };
}

export function writingText(body: Body, quote?: string) {
  if (body.html) return plain(writingParts(body.html).root);
  return body.text.slice(0, body.text.length - quotedTail(body.text, quote).length);
}

export function reviseBody(body: Body, suggestion: string, quote?: string) {
  if (!body.html) return { text: suggestion + quotedTail(body.text, quote), html: undefined };
  const { root, preserved } = writingParts(body.html);
  if (plain(root) === suggestion) return { text: body.text, html: body.html };
  const media = Array.from(root.querySelectorAll("a[href], img")).filter(
    (node) => !node.parentElement?.closest("a[href]"),
  );
  root.replaceChildren();
  let remainder = suggestion;
  const missing: Element[] = [];
  for (const item of media) {
    const label = plain(item);
    const match = [label, item.getAttribute("href"), item.textContent].find(
      (token) => !!token && remainder.includes(token),
    );
    if (!match) {
      missing.push(item);
      continue;
    }
    const offset = remainder.indexOf(match);
    root.append(lines(remainder.slice(0, offset)), item);
    remainder = remainder.slice(offset + match.length);
  }
  root.append(lines(remainder));
  for (const item of missing) root.append(document.createElement("br"), item);
  root.append(...preserved);
  return read(root);
}
