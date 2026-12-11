import { describe, expect, it } from "vite-plus/test";

import { isSentryMail, sentryIssueFromMail } from "./sentryIssue";

describe("sentryIssueFromMail", () => {
  it("reads the issue, its title and project from an alert email", () => {
    const issue = sentryIssueFromMail({
      subject: "[Sentry] ACME-API-3F - TypeError: Cannot read properties of undefined",
      bodies: [
        `<a href="https://acme.sentry.io/issues/4511223344/?referrer=alert_email&amp;alert_type=email">View on Sentry</a>
         <a href="https://acme.sentry.io/alerts/rules/acme-api/77/details/">Alert rule</a>
         <a href="https://acme.sentry.io/issues/4511223344/events/abc/">Event</a>`,
      ],
    });
    expect(issue).toEqual({
      groupId: "4511223344",
      title: "TypeError: Cannot read properties of undefined",
      url: "https://acme.sentry.io/issues/4511223344/",
      project: "acme-api",
    });
  });

  it("falls back to the short id's project and the organizations link form", () => {
    const issue = sentryIssueFromMail({
      subject: "WEB-APP-12 - Failed to fetch",
      bodies: ["Details: https://sentry.io/organizations/acme/issues/987/?project=42"],
    });
    expect(issue?.project).toBe("web-app");
    expect(issue?.url).toBe("https://sentry.io/organizations/acme/issues/987/");
    expect(issue?.title).toBe("Failed to fetch");
  });

  it("skips digests that link several issues, and mail with none", () => {
    const digest = "https://acme.sentry.io/issues/1/ https://acme.sentry.io/issues/2/";
    expect(sentryIssueFromMail({ subject: "Weekly report", bodies: [digest] })).toBeNull();
    expect(sentryIssueFromMail({ subject: "Hello", bodies: ["no links"] })).toBeNull();
  });

  it("recognizes Sentry mail by sender or label", () => {
    expect(isSentryMail({ from: "noreply@md.getsentry.com", labels: [] })).toBe(true);
    expect(isSentryMail({ from: "ana@acme.com", labels: ["Sentry"] })).toBe(true);
    expect(isSentryMail({ from: "ana@notsentry.io.example", labels: [] })).toBe(false);
  });
});
