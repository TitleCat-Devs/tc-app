import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { replaceThreadLinks } from "@t3tools/shared/threadLinks";

const CONTEXT_TAG =
  /(<|&lt;|\\u003c)(\/?)(t3[_-][\w-]+|context|assistant_citations|user_request|environment_context|runtime_info|system(?:[-_][\w-]+)?|developer(?:_instructions)?|instructions|user_instructions)(?=[\s/>]|&gt;|\\u003e|$)[^<>]*?(?:>|&gt;|\\u003e|$)/gi;

// The provider escapes literal closing tags inside a payload. Only the matching outer
// delimiter ends that envelope. An incomplete envelope stops at this message's end.
function maskEnvelopes(text: string) {
  let open: string | undefined;
  let depth = 0;
  let start = 0;
  let result = "";
  for (const match of text.matchAll(CONTEXT_TAG)) {
    const [, delimiter, closing, tag] = match;
    const key = (delimiter! + tag!).toLowerCase();
    if (open && key !== open) continue;
    if (!open) {
      if (tag!.toLowerCase() === "context" && !/\skind\s*=/i.test(match[0])) continue;
      result += text.slice(start, match.index) + "[context]";
      open = key;
    }
    if (closing) depth = Math.max(0, depth - 1);
    else if (!/\/(?:>|&gt;|\\u003e)$/i.test(match[0])) depth++;
    if (!depth) {
      open = undefined;
      start = match.index + match[0].length;
    }
  }
  return open ? result : result + text.slice(start);
}

const CONTEXT_LINK =
  /!?\[([^[\]\r\n]*)\]\(<?(t3-context:\/\/v1\/thread\/|t3-(?:context|citation|thread):)[^\s)]+\)/gi;
const PROVIDER_MARKER = /\[([a-z][\w -]*): ([^[\]\r\n]*?); ref=[\w-]+\]/gi;
const AGENTS_HEADING =
  /# AGENTS\.md instructions for [^\r\n]+\r?\n(?=(?:<|&lt;|\\u003c)instructions\b)/gi;
const HISTORY =
  /(?:^|\n)(?:# AGENTS\.md instructions for |\{[^\r\n]*"description":"Saved thread history from another environment|Provider context handoff\. Thread:|\[Historical \w+; \w+; thread=)[\s\S]*/i;

function withoutContext(text: string) {
  const prose = maskEnvelopes(text.replace(AGENTS_HEADING, ""))
    .replace(HISTORY, "\n[context]")
    .replace(/\[T3 Code:[^[\]\r\n]*\]/gi, "[context]")
    .replace(PROVIDER_MARKER, (_, kind: string, label: string) =>
      kind.toLowerCase() === "thread" ? label : "",
    );
  return replaceThreadLinks(prose, (_, label) => label || "[thread]")
    .replace(CONTEXT_LINK, (_, label: string, href: string) =>
      /thread/i.test(href) ? label || "[thread]" : "",
    )
    .replace(/<?t3-thread:\/\/[^\s<>)]*>?/gi, "[thread]")
    .replace(/<?t3-(?:context|citation):\/\/[^\s<>)]*>?/gi, "[context]");
}

const ATTACHMENT_PATH =
  /(?:file:\/\/)?(?:[a-z]:)?(?:[/\\](?:Application Support|[^/\\\s"'\x60<>()[\]]+)){0,32}[/\\]attachments[/\\]([a-z\d_-]{1,128})(?:\.[a-z\d]{1,10})?(?:[:#]L?\d+(?:-L?\d+)?)?(?![\w/\\-]|\.\w)/gi;
const PRIVATE_KEY =
  /-----BEGIN [A-Z\d ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z\d ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi;
const ACCESS_KEY =
  /\b(?:grn_[a-z\d._~+/-]{8,}|sk-[a-z\d_-]{16,}|[sr]k_(?:test|live)_[a-z\d]{16,}|(?:AKIA|ASIA)[A-Z\d]{16}|gh[pousr]_[a-z\d]{20,}|github_pat_[a-z\d_]{20,}|xox[baprs]-[a-z\d-]{10,}|AIza[a-z\d_-]{30,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|ya29\.[\w.-]{10,})/gi;
const URL_LOGIN = /(\b[a-z][a-z\d+.-]{1,20}:\/\/)[^\s:/@]+:[^\s/@]+@/gi;
const AUTHORIZATION =
  /\b(?:Bearer[ \t]+(?!authentication\b|credentials\b|tokens?\b)[a-z\d._~+/-]{8,}|Basic[ \t]+[a-z\d+/]{20,})=*/gi;
const COOKIES = /(\b(?:set-)?cookie:[ \t]*)[^\s=;]+=[^\s;]*(?:;[ \t]*[^\s=;]+=[^\s;]*)*/gi;
const FIELD =
  /(?:\b|_)(?:password|passwd|api[ _-]?key|secret(?:[ _-]?(?:access[ _-]?)?key)?|(?:access[ _-]?|refresh[ _-]?)?token|authorization|cookie)["']?(?:[ \t]*[=:][ \t]*|[ \t]+is[ \t]+)/;
const FLAG = /--(?:password|passwd|api[-_]key|token|secret)[ \t]+/;
const VALUE =
  /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`[^`\r\n]*`|(?:(?:Bearer|Basic)[ \t]+)?(?:[^\s"',;&`<>(){}[\]]|&(?![\w.-]+=))+/;
const ASSIGNMENT = new RegExp(`(${FIELD.source}|${FLAG.source})(${VALUE.source})`, "gi");

function maskAssignment(
  match: string,
  prefix: string,
  value: string,
  offset: number,
  text: string,
) {
  // "The password is missing" and "API key: how to rotate it" are ordinary prose.
  if (/^[a-z]+[.!?]?$/i.test(value)) {
    if (/\bis[ \t]+$/i.test(prefix)) return match;
    if (/:[ \t]+$/.test(prefix) && /^[ \t]+[a-z]/i.test(text.slice(offset + match.length)))
      return match;
  }
  return prefix + "[redacted]" + (value.endsWith(".") ? "." : "");
}

export function clip(text: string, limit: number) {
  return text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit);
}

export function publicTranscriptText(text: string, attached: ReadonlySet<string>) {
  return publicDisplayText(withoutContext(text), attached).trim();
}

// Indentation, whitespace and code fragments are meaningful in commands and diffs.
export function publicDisplayText(text: string, attached: ReadonlySet<string>) {
  let prose = text;
  if (/attachments/i.test(prose)) {
    prose = prose
      .replace(ATTACHMENT_PATH, (path, id: string) =>
        attached.has(id) || /[/\\]userdata[/\\]attachments[/\\]/i.test(path)
          ? "[attachment]"
          : path,
      )
      .replace(/!?\[[^\]\r\n]{0,255}\]\(\[attachment\]\)/g, "[attachment]");
  }
  return prose
    .replace(PRIVATE_KEY, "[redacted]")
    .replace(/data:[\w.+/-]+;base64,[a-z\d+/=]+/gi, "[attachment]")
    .replace(URL_LOGIN, "$1[redacted]@")
    .replace(COOKIES, "$1[redacted]")
    .replace(ASSIGNMENT, maskAssignment)
    .replace(AUTHORIZATION, "[redacted]")
    .replace(ACCESS_KEY, "[redacted]")
    .replace(/(\/api\/assets\/)[\w.-]+\//gi, "$1[redacted]/")
    .replace(
      /([?&](?:sig(?:nature)?|x-amz-(?:signature|credential|security-token)|x-goog-signature|access_token|code)=)[^&\s"'<>]+/gi,
      "$1[redacted]",
    );
}
