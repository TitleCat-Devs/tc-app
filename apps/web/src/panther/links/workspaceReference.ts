import {
  TITLECAT_ADMIN_HOSTNAME,
  TITLECAT_SLACK_HOSTNAME,
  TITLECAT_SLACK_WORKSPACE_URL,
} from "@t3tools/shared/forkBrand";

import { getCompany, getIssueLinks, getPerson } from "../crm/crmApi";
import { isRecordUuid } from "../records/recordLinks";
import { fetchConversation, fetchIdentity } from "../slack/slackApi";
import { tsFromParam } from "../slack/slackLogic";
import { parseSlackSearch } from "../slack/slackRoute";
import {
  isPublicSlackChannel,
  needsSlackConnection,
  readSlackDirectory,
  slackAccountSignal,
} from "../slack/slackStore";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  crmCompanyRef,
  crmIssueRef,
  crmPersonRef,
  presentRefs,
  slackMessageRef,
  type ItemRef,
} from "./itemRef";

const ISSUE = /^TIT-[1-9]\d{0,11}$/i;
const CHANNEL = /^C[A-Z0-9]{1,31}$/;
const TIMESTAMP = /^[1-9]\d{0,11}\.\d{6}$/;

function crmKey(kind: string, id: string) {
  if (kind === "crm-issue" && ISSUE.test(id)) return `crm-issue:${id.toUpperCase()}`;
  if (kind !== "crm-issue" && kind !== "crm-company" && kind !== "crm-person") return null;
  return isRecordUuid(id) ? `${kind}:${id.toLowerCase()}` : null;
}

function slackKey(channel: string, ts: string | null) {
  if (!ts || !CHANNEL.test(channel) || !TIMESTAMP.test(ts)) return null;
  return `slack:${channel}:${ts}`;
}

/** Match one whole token. Only the exact IDs survive, even when a URL contains a signature. */
export function workspaceReference(value: string): string | null {
  if (value.length > 4096 || /[\s\\\p{Cc}]/u.test(value)) return null;
  if (ISSUE.test(value)) return crmKey("crm-issue", value);

  // Only accept a bare hostname and the literal route, before URL parsing collapses dot segments.
  const url = /^(?:https:\/\/([a-z0-9.-]+))?(\/[^?#]*)(\?[^#]*)?(?:#.*)?$/i.exec(value);
  if (!url) return null;
  const host = url[1]?.toLowerCase();
  const path = url[2]!.replace(/\/$/, "");
  const query = new URLSearchParams(url[3]);
  if (host === TITLECAT_SLACK_HOSTNAME) {
    const message = /^\/archives\/([^/]+)\/(p\d+)$/.exec(path);
    if (!message) return null;
    const channel = message[1]!;
    const cid = query.getAll("cid");
    if (cid.length > 1 || (cid.length === 1 && cid[0] !== channel)) return null;
    // A pasted thread_ts is only a navigation hint. Only Slack can confirm a parent.
    return slackKey(channel, tsFromParam(message[2]));
  }
  if (host === TITLECAT_ADMIN_HOSTNAME && path === "/internal/crm") {
    const targets = [...query].filter(
      ([key]) => key === "issue" || key === "company" || key === "person",
    );
    if (targets.length !== 1) return null;
    const [tag, id] = targets[0]!;
    return crmKey(`crm-${tag}`, id);
  }
  if (host) return null;
  if (path === "/slack") {
    const channels = query.getAll("c");
    const messages = [...query.getAll("at"), ...query.getAll("msg")];
    if (channels.length !== 1 || messages.length !== 1) return null;
    const { c, at } = parseSlackSearch({ c: channels[0], at: messages[0] });
    return c ? slackKey(c, tsFromParam(at)) : null;
  }
  const crm = /^\/crm\/(issues|companies|people)\/([^/]+)$/.exec(path);
  if (!crm) return null;
  const kind =
    crm[1] === "issues" ? "crm-issue" : crm[1] === "companies" ? "crm-company" : "crm-person";
  return crmKey(kind, crm[2]!);
}

async function publicChannel(channel: string, signal: AbortSignal) {
  const directory = readSlackDirectory();
  const identity = directory?.verified ? directory.identity : await fetchIdentity(signal);
  signal.throwIfAborted();
  if (identity.url.replace(/\/?$/, "/") !== TITLECAT_SLACK_WORKSPACE_URL) return false;
  if (directory?.verified && directory.conversationsById.has(channel)) {
    return isPublicSlackChannel(directory, identity.team_id, channel);
  }
  // A cold directory would load all users and conversations. Verify just this channel instead.
  const conversation = await fetchConversation(channel, signal);
  signal.throwIfAborted();
  return isPublicSlackChannel(
    {
      verified: true,
      identity,
      users: new Map(),
      bots: new Map(),
      conversations: [conversation],
      conversationsById: new Map([[conversation.id, conversation]]),
    },
    identity.team_id,
    channel,
  );
}

async function lookup(key: string, signal: AbortSignal): Promise<ReadonlyArray<ItemRef>> {
  const [kind, id, ts] = key.split(":");
  if (!kind || !id) return [];
  if (kind === "slack") {
    if (!ts || slackKey(id, ts) !== key) return [];
    const current = AbortSignal.any([signal, slackAccountSignal()]);
    if (!(await publicChannel(id, current))) return [];
    current.throwIfAborted();
    return presentRefs([slackMessageRef(id, ts, "Slack message")]).map(({ id, kind, title }) => ({
      id,
      kind,
      title,
      staffWide: true,
    }));
  }
  if (crmKey(kind, id) !== key) return [];
  if (kind === "crm-issue") {
    const { issue } = await getIssueLinks(id, signal);
    if (issue.staffWide !== true || !isRecordUuid(issue.id)) return [];
    if (ISSUE.test(id) ? issue.identifier.toUpperCase() !== id : issue.id.toLowerCase() !== id)
      return [];
    const title = ISSUE.test(issue.identifier) ? issue.identifier.toUpperCase() : "CRM issue";
    const ref = crmIssueRef(issue.id.toLowerCase(), title);
    return ref ? [{ ...ref, staffWide: true }] : [];
  }
  const record =
    kind === "crm-company"
      ? (await getCompany(id, signal)).company
      : (await getPerson(id, signal)).person;
  if (record.id.toLowerCase() !== id) return [];
  const ref =
    kind === "crm-company" ? crmCompanyRef(id, "CRM company") : crmPersonRef(id, "CRM contact");
  return ref ? [{ id: ref.id, kind: ref.kind, title: ref.title }] : [];
}

export async function resolveWorkspaceReference(
  key: string,
  signal: AbortSignal,
): Promise<ReadonlyArray<ItemRef>> {
  signal.throwIfAborted();
  if (key.length > 80) return [];
  const refs = await lookup(key, signal).catch((error: unknown) => {
    const status = titlecatErrorStatus(error);
    if (status === 403 || status === 404 || needsSlackConnection(error)) return [];
    throw error;
  });
  signal.throwIfAborted();
  return refs;
}
