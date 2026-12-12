import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { describe, expect, it } from "vite-plus/test";

import { prepareMailHtml } from "./mailHtml";

function parse(srcDoc: string) {
  return new DOMParser().parseFromString(srcDoc, "text/html");
}

describe("prepareMailHtml", () => {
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
