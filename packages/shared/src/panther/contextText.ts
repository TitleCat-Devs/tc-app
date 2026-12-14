import { truncate } from "../String.ts";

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

export function redactCredentials(prose: string) {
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

export function titleExcerpt(text: string, limit: number) {
  // Title generation resolves links in user text. Links inside an attached item aren't requests.
  const prose = redactCredentials(text.slice(0, 4_000))
    .replace(
      /^(?:from|to|cc|bcc|sent|attachments \(names only\)):[^\r\n]*|^>.*|^On .+ wrote:$/gim,
      "",
    )
    .replace(/(?:https?|t3-context|file):\/\/\S+|(?:^|\s)\S+@\S+/gi, "")
    .replace(/\s+/g, " ");
  return truncate(prose, limit);
}

type Entry = { readonly body: string };

export function titleMessages(item: Entry & { readonly thread?: readonly Entry[] | undefined }) {
  // A follow-up like "Any news?" often refers to the first message or the preceding reply.
  const thread = item.thread;
  const earlier = thread?.length
    ? [...new Set([thread[0]!, thread.at(-1)!])]
        .map((entry) => titleExcerpt(entry.body, 235))
        .filter(Boolean)
    : [];
  return {
    earlier: earlier.length ? earlier : undefined,
    latest: titleExcerpt(item.body, 400) || undefined,
  };
}
