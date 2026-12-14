import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { describe, expect, it } from "vite-plus/test";

import { draftSeed } from "./compose";
import {
  changeQuote,
  changeSignature,
  editedBody,
  previewMailHtml,
  reviseBody,
  writingText,
} from "./mailBody";
import { prepareMailHtml } from "./mailHtml";
import { bytesToBase64Url, parseMessage } from "./mime";

function parse(srcDoc: string) {
  return new DOMParser().parseFromString(srcDoc, "text/html");
}

describe("Gmail draft editing", () => {
  it("only sends authored text for revision and keeps the full forwarded message", () => {
    const forwarded =
      "\n\n---------- Forwarded message ---------\nFrom: Lee <lee@example.org>\n\nPrivate details";
    const original = { text: "See below" + forwarded };
    for (const body of [original, changeSignature(original, "<b>Jordan</b>")]) {
      expect(writingText(body)).toBe("See below");
      const revised = reviseBody(body, "Please review");
      expect(writingText(revised)).toBe("Please review");
      expect(revised.text.endsWith(forwarded)).toBe(true);
    }
  });

  it("reopens inline photos, preserves their IDs through edits and keeps remote resources inert", () => {
    const html = `<div onclick="bad()" class="absolute hidden" style="background:url(https://tracker.invalid);position:fixed">Hi
      <a href="javascript:bad()">there</a><script>bad()</script><iframe src="https://tracker.invalid"></iframe>
      <img src="cid:image@draft" alt="Photo" onerror="bad()">
      <img src="https://tracker.invalid/logo" srcset="https://tracker.invalid/bigger" alt="Logo"></div>`;
    const draft = parseMessage({
      id: "m",
      threadId: "t",
      labelIds: ["DRAFT"],
      payload: {
        mimeType: "multipart/related",
        parts: [
          {
            mimeType: "text/html",
            body: { data: bytesToBase64Url(new TextEncoder().encode(html)) },
          },
          {
            mimeType: "image/png",
            filename: "photo.png",
            headers: [{ name: "Content-ID", value: "<image@draft>" }],
            body: { attachmentId: "image", size: 12 },
          },
        ],
      },
    });
    const unsupported = draftSeed({
      ...draft,
      content: {
        ...draft.content,
        attachments: [],
        html: '<div>Reply</div><img src="cid:no-match"><img src="data:image/tiff;base64,AAAA">',
      },
    });
    expect(unsupported.html).toContain("cid:no-match");
    expect(unsupported.html).toContain("data:image/tiff;base64,AAAA");
    expect(previewMailHtml(unsupported.html!)).not.toContain(' src="');
    const seed = draftSeed(draft);
    const editor = document.createElement("div");
    editor.innerHTML = previewMailHtml(seed.html!);
    expect(
      editor.querySelector(
        "[src], [srcset], [href], [style], [class], [onerror], [onclick], iframe, script",
      ),
    ).toBeNull();
    expect(editor.querySelectorAll("img")).toHaveLength(2);
    editor.querySelector("img")!.src = "blob:https://example.invalid/temporary";
    editor.append("Added");
    const edited = editedBody(editor);
    expect(edited.text).toContain("[Photo]");
    expect(edited.html).toContain('src="cid:image@draft"');
    expect(edited.html).toContain('src="https://tracker.invalid/logo"');
    expect(edited.html).not.toContain("blob:");
    editor.querySelector("img")!.remove();
    expect(editedBody(editor).ids.size).toBe(0);
  });

  it("keeps a single formatted signature above the quote and preserves links and photos on revision", () => {
    const quote = "\n\nOn Monday, Lee wrote:\n> Which county?";
    const first = changeSignature({ text: "Hello" + quote }, "<strong>First</strong>", quote);
    const updated = changeSignature(first, '<b style="color: red">New</b>', quote);
    expect(updated.html).not.toContain("First");
    expect(updated.html?.match(/class="gmail_signature"/g)).toHaveLength(1);
    expect(updated.html).toContain("color: red");
    expect(writingText(updated, quote)).toBe("Hello");
    const withItems = {
      ...updated,
      html: updated.html!.replace(
        "Hello",
        'Hello <a href="https://example.org">Lee</a><img src="cid:photo" alt="County">',
      ),
    };
    const revised = reviseBody(withItems, "Hi Lee", quote);
    expect(revised.html).toContain('<a href="https://example.org">Lee</a>');
    expect(revised.html).toContain('src="cid:photo"');
    expect(revised.text).toContain("Hi Lee <https://example.org>");
    expect(revised.text.endsWith(quote)).toBe(true);
    expect(changeQuote(revised, quote, true).text).not.toContain("Which county?");
    expect(changeSignature(revised, null, quote).text).not.toContain("New");
  });
});

describe("prepareMailHtml", () => {
  it("links addresses and bare URLs without changing authored links, punctuation or CSS", () => {
    const { srcDoc, contentIds, remoteImageCount } = prepareMailHtml(
      "<style>p{background:url(https://example.org/bg)}</style>" +
        "<p>See (https://app.titlecat.com/t/12-example-rd?x=1&amp;y=2), www.example.org and me@example.org.</p>" +
        '<a href="https://example.org/actual"><strong>https://example.org/caption</strong></a>' +
        '<code>https://example.org/code</code><a href="/internal">Local</a>' +
        '<a href="www.example.org/page">Sender link</a><pre>example.org/text</pre>' +
        '<img src="CID:%3Clogo%40example.org%3E"><img src="cid:%broken">' +
        '<div class="gmail_quote">Earlier https://example.org/a_(b).</div>',
      {
        showRemoteImages: false,
        inlineImages: new Map([["logo@example.org", "data:image/png;base64,AAAA"]]),
      },
    );
    const doc = parse(srcDoc);
    expect([...doc.querySelectorAll("a[href]")].map((link) => link.getAttribute("href"))).toEqual([
      "https://app.titlecat.com/t/12-example-rd?x=1&y=2",
      "https://www.example.org",
      "mailto:me@example.org",
      "https://example.org/actual",
      "https://www.example.org/page",
      "https://example.org/text",
      "https://example.org/a_(b)",
    ]);
    expect(doc.querySelector("p")?.textContent).toBe(
      "See (https://app.titlecat.com/t/12-example-rd?x=1&y=2), www.example.org and me@example.org.",
    );
    expect(doc.querySelectorAll("a a, code a")).toHaveLength(0);
    expect(doc.querySelector("details a")?.textContent).toBe("https://example.org/a_(b)");
    expect(doc.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect([...contentIds]).toEqual(["logo@example.org", "%broken"]);
    expect(remoteImageCount).toBe(1);
  });

  it("extracts only explicit record destinations from the displayed message", () => {
    const site = `https://${TITLECAT_ADMIN_HOSTNAME}`;
    const { records } = prepareMailHtml(
      `<a href="${site}/tc/17?signature=private">Review this file</a>
       <p>Also see ${site}/tc/17 and ${site}/feedback-reviews/24.</p>
       <a href="https://example.test/tc/25">${site}/tc/25</a>
       <div style="display:none"><a href="${site}/tc/26">Hidden</a></div>
       <div class="gmail_quote"><a href="${site}/tc/27">Earlier file</a></div>
       <img src="${site}/tc/28"><script>open("${site}/tc/29")</script>`,
      { showRemoteImages: false, inspectRecords: true, inlineImages: new Map() },
    );
    expect(records).toEqual([
      { kind: "commitment", id: "17" },
      { kind: "feedback", id: "24" },
    ]);
  });

  it("strips active content, blocks remote images by default and resolves cid images", () => {
    const { srcDoc, remoteImageCount, styled } = prepareMailHtml(
      `<html><head><style>p{color:red}</style><meta http-equiv="refresh" content="0;url=https://evil"></head>
       <body><script>alert(1)</script><p onclick="steal()">Hi</p>
       <a href="javascript:alert(1)">bad</a><a href="https://titlecat.com">ok</a>
       <img src="https://tracker.example/pixel.gif"><img src="cid:logo@x">
       <form action="https://evil"><input name="password"></form>
       <iframe src="https://evil"></iframe><svg><script>alert(2)</script></svg></body></html>`,
      {
        showRemoteImages: false,
        inlineImages: new Map([["logo@x", "data:image/png;base64,AAAA"]]),
      },
    );
    const document = parse(srcDoc);
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(csp?.getAttribute("content")).toContain("img-src data:;");
    expect(csp?.getAttribute("content")).toContain("default-src 'none'");
    expect(
      document.querySelectorAll("script, form, input, iframe, meta[http-equiv=refresh]"),
    ).toHaveLength(0);
    expect(document.querySelector("[onclick]")).toBeNull();
    const links = [...document.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([null, "https://titlecat.com"]);
    expect(links[1]?.getAttribute("rel")).toBe("noopener noreferrer");
    const images = [...document.querySelectorAll("img")].map((image) => image.getAttribute("src"));
    expect(images).toEqual([null, "data:image/png;base64,AAAA"]);
    expect(remoteImageCount).toBe(1);
    expect(styled).toBe(true);
    expect(document.head.textContent).toContain("p{color:red}");
  });

  it("allows remote images when asked and folds quoted replies", () => {
    const { srcDoc, styled } = prepareMailHtml(
      `<div dir="ltr">Thanks!</div><div class="gmail_quote"><div class="gmail_attr">On Wed, A wrote:</div>
       <blockquote class="gmail_quote">Earlier <img src="https://cdn.example/a.png"></blockquote></div>`,
      { showRemoteImages: true, inlineImages: new Map() },
    );
    const document = parse(srcDoc);
    expect(
      document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
    ).toContain("img-src data: https: http:");
    expect(document.querySelector("img")?.getAttribute("src")).toBe("https://cdn.example/a.png");
    const details = document.querySelectorAll("details.panther-quote");
    expect(details).toHaveLength(1);
    expect(details[0]?.textContent).toContain("On Wed, A wrote:");
    expect(document.body.firstElementChild?.textContent).toBe("Thanks!");
    expect(styled).toBe(false);
  });
});
