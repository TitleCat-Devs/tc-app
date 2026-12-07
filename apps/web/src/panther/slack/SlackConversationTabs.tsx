import { ExternalLinkIcon, FileIcon, ImageIcon, LinkIcon, SearchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

import { useTitlecatQuery } from "../useTitlecatQuery";
import { parseMrkdwn, type MrkdwnNode } from "./mrkdwn";
import {
  fetchBot,
  fetchConversationFiles,
  searchMessages,
  type SlackConversation,
  type SlackFile,
  type SlackMessage,
  type SlackUser,
} from "./slackApi";
import { useSlack } from "./slackContext";
import { SlackDocumentViewer } from "./SlackDocumentViewer";
import { useFileDialogs } from "./SlackFileMenu";
import { FileThumbnail, MediaTile } from "./SlackFiles";
import { isImageFile, tsToDate, userLabel } from "./slackLogic";
import { ConversationDetails } from "./SlackPanels";
import { SlackAvatar } from "./SlackAvatar";
import { slackFileName } from "./fileProxy";

type Filter = "all" | "files" | "media" | "links";

interface LinkItem {
  readonly url: string;
  readonly ts: string;
  readonly user: string | undefined;
}

function collectLinks(nodes: ReadonlyArray<MrkdwnNode>, into: string[]) {
  for (const node of nodes) {
    if (node.type === "link") into.push(node.url);
    if (
      node.type === "bold" ||
      node.type === "italic" ||
      node.type === "strike" ||
      node.type === "quote"
    ) {
      collectLinks(node.children, into);
    }
  }
}

/** Web links in messages, newest first and each URL once. */
function linksIn(
  messages: ReadonlyArray<{ readonly ts: string; readonly text?: string; readonly user?: string }>,
): LinkItem[] {
  const seen = new Set<string>();
  const links: LinkItem[] = [];
  for (const message of [...messages].toSorted((a, b) => Number(b.ts) - Number(a.ts))) {
    const urls: string[] = [];
    collectLinks(parseMrkdwn(message.text ?? ""), urls);
    for (const url of urls) {
      if (!/^https?:/i.test(url) || seen.has(url)) continue;
      seen.add(url);
      links.push({ url, ts: message.ts, user: message.user });
    }
  }
  return links;
}

const isMedia = (file: SlackFile) =>
  isImageFile(file) || file.mimetype?.startsWith("video/") === true;

/** Slack search's `in:` modifier: `in:#channel` or `in:@person`. */
function searchScope(conversation: SlackConversation, users: ReadonlyMap<string, SlackUser>) {
  if (conversation.is_im) {
    const handle = users.get(conversation.user ?? "")?.name;
    return handle ? `in:@${handle}` : `in:<@${conversation.user ?? ""}>`;
  }
  return conversation.name ? `in:#${conversation.name}` : `in:<#${conversation.id}>`;
}

function splitUrl(url: string) {
  const parsed = URL.parse(url);
  if (parsed === null) return { host: url, path: "" };
  return {
    host: parsed.hostname.replace(/^www\./, ""),
    path: `${parsed.pathname}${parsed.search}`,
  };
}

const shortDate = (date: Date) =>
  date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function RowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4.5">
      {children}
    </span>
  );
}

/** Files and links shared in a conversation, like Slack's "Files & links" tab. */
export function FilesTab({
  conversation,
  messages,
}: {
  readonly conversation: SlackConversation;
  /** Loaded history, used while Slack's file listing is unavailable. */
  readonly messages: ReadonlyArray<SlackMessage>;
}) {
  const { directory } = useSlack();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<SlackFile | null>(null);
  const dialogs = useFileDialogs();
  const files = useTitlecatQuery(`slack-files:${conversation.id}`, (signal) =>
    fetchConversationFiles(conversation.id, signal),
  );
  const linkSearch = useTitlecatQuery(
    `slack-links:${conversation.id}`,
    async (signal) =>
      (
        await searchMessages(
          `has:link ${searchScope(conversation, directory.users)}`,
          { count: 60 },
          signal,
        )
      ).matches,
  );
  const loadedFiles = messages.flatMap((message): SlackFile[] =>
    (message.files ?? []).map((file) => ({
      ...file,
      ...(message.user && !file.user ? { user: message.user } : {}),
      created: file.created ?? Number(message.ts.split(".")[0]),
    })),
  );
  const allFiles: ReadonlyArray<SlackFile> = (
    files.status === "ready" ? files.data : loadedFiles
  ).filter((file) => file.mode !== "tombstone");
  const allLinks = linksIn([
    ...(linkSearch.status === "ready" ? linkSearch.data : []),
    ...messages,
  ]);
  const needle = query.trim().toLowerCase();
  const matches = (text: string | undefined) =>
    needle === "" || (text ?? "").toLowerCase().includes(needle);
  const shownFiles = allFiles.filter((file) => matches(file.title) || matches(file.name));
  const shownLinks = allLinks.filter((link) => matches(link.url));
  const media = shownFiles.filter(isMedia);
  const documents = shownFiles.filter((file) => !isMedia(file));
  const gallery = media.filter(isImageFile);
  const rows = [
    ...(filter === "all" || filter === "files"
      ? documents.map((file) => ({ kind: "file" as const, file, at: file.created ?? 0 }))
      : []),
    ...(filter === "all" || filter === "links"
      ? shownLinks.map((link) => ({ kind: "link" as const, link, at: Number(link.ts) }))
      : []),
  ].toSorted((a, b) => b.at - a.at);
  const showMedia = (filter === "all" || filter === "media") && media.length > 0;
  const loading = files.status === "loading" || linkSearch.status === "loading";
  const partial = files.status === "error" || linkSearch.status === "error";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-5 py-5">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            placeholder="Search files and links"
            aria-label="Search files and links"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </InputGroup>
        <div className="flex items-center gap-3">
          <ToggleGroup
            aria-label="Show"
            value={[filter]}
            onValueChange={(value) => {
              const next = value[0] as Filter | undefined;
              if (next) setFilter(next);
            }}
          >
            <Toggle value="all">All</Toggle>
            <Toggle value="files">Files</Toggle>
            <Toggle value="media">Media</Toggle>
            <Toggle value="links">Links</Toggle>
          </ToggleGroup>
          {loading ? <Spinner size="sm" tone="muted" /> : null}
        </div>
        {partial ? (
          <p className="text-muted-foreground text-xs">
            Showing what's in the loaded messages. Slack's full file list isn't available here yet.
          </p>
        ) : null}
        {showMedia ? (
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold text-muted-foreground text-sm">Photos and videos</h3>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {(filter === "media" ? media : media.slice(0, 6)).map((file) =>
                isImageFile(file) ? (
                  <FileThumbnail
                    key={file.id}
                    file={file}
                    gallery={gallery}
                    channel={conversation.id}
                  />
                ) : (
                  <MediaTile key={file.id} file={file} onOpen={() => setOpened(file)} />
                ),
              )}
            </div>
          </section>
        ) : null}
        {rows.length > 0 ? (
          <div className="flex flex-col divide-y overflow-hidden rounded-xl border">
            {rows.map((row) => {
              if (row.kind === "file") {
                const { file } = row;
                return (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setOpened(file)}
                    className="flex cursor-pointer items-center gap-3 px-4 py-3 text-start outline-none hover:bg-muted/60 focus-visible:bg-muted/60"
                  >
                    <RowIcon>
                      {file.mimetype?.startsWith("image/") ? <ImageIcon /> : <FileIcon />}
                    </RowIcon>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-sm">
                        {slackFileName(file, "File")}
                      </span>
                      <span className="block truncate text-muted-foreground text-xs">
                        {[
                          file.user ? `Shared by ${userLabel(file.user, directory.users)}` : null,
                          file.created ? shortDate(new Date(file.created * 1000)) : null,
                        ]
                          .filter(Boolean)
                          .join(" on ")}
                      </span>
                    </span>
                  </button>
                );
              }
              const { host, path } = splitUrl(row.link.url);
              return (
                <a
                  key={row.link.url}
                  href={row.link.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="flex items-center gap-3 px-4 py-3 hover:bg-muted/60"
                >
                  <RowIcon>
                    <LinkIcon />
                  </RowIcon>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-sm">{host}</span>
                    <span className="block truncate text-muted-foreground text-xs">
                      {path || shortDate(tsToDate(row.link.ts))}
                    </span>
                  </span>
                </a>
              );
            })}
          </div>
        ) : !loading && !showMedia ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>{needle ? "Nothing matches" : "No files or links yet"}</EmptyTitle>
              <EmptyDescription>
                {needle
                  ? "Try another search."
                  : "Files and links shared in this conversation show up here."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
      </div>
      {opened === null ? null : (
        <SlackDocumentViewer
          file={opened}
          channel={conversation.id}
          onClose={() => setOpened(null)}
          onAction={dialogs.run}
        />
      )}
      {dialogs.node}
    </div>
  );
}

function AppAbout({ user }: { readonly user: SlackUser }) {
  const { directory } = useSlack();
  const botId = user.profile?.bot_id;
  const bot = useTitlecatQuery(`slack-bot:${botId ?? ""}`, () =>
    botId === undefined ? Promise.resolve(null) : fetchBot(botId),
  );
  const info = bot.status === "ready" ? bot.data : null;
  const name = user.profile?.real_name || info?.name || user.real_name || user.name;
  const icon =
    user.profile?.image_192 ??
    user.profile?.image_72 ??
    info?.icons?.image_72 ??
    info?.icons?.image_48;
  const appId = user.profile?.api_app_id ?? info?.app_id;
  const slackUrl = appId
    ? `https://slack.com/app_redirect?app=${appId}&team=${directory.identity.team_id}`
    : `${directory.identity.url}team/${user.id}`;
  return (
    <div className="flex items-center gap-4">
      <SlackAvatar name={name} image={icon} bot size="lg" />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="truncate font-bold text-2xl">{name}</h2>
          <Badge variant="secondary" size="sm">
            App
          </Badge>
        </div>
        {user.profile?.title ? (
          <p className="text-muted-foreground text-sm">{user.profile.title}</p>
        ) : null}
        <p className="mt-1 text-sm">
          Mention it as{" "}
          <span className="rounded-sm bg-info/10 px-0.5 font-medium text-info-foreground">
            @{user.profile?.display_name || user.name}
          </span>
        </p>
      </div>
      <span className="flex-1" />
      <Button
        variant="outline"
        className="max-sm:hidden"
        render={<a href={slackUrl} target="_blank" rel="noreferrer noopener" />}
      >
        <ExternalLinkIcon />
        Open in Slack
      </Button>
    </div>
  );
}

/** An app's profile, or a channel's details, in the conversation's About tab. */
export function AboutTab({ conversation }: { readonly conversation: SlackConversation }) {
  const { directory } = useSlack();
  const partner = conversation.is_im ? directory.users.get(conversation.user ?? "") : undefined;
  if (partner?.is_bot) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-6">
          <AppAbout user={partner} />
          <div className="rounded-xl border bg-muted/40 px-4 py-3 text-sm">
            <p className="font-semibold">Home tab</p>
            <p className="text-muted-foreground">
              An app's Home tab and settings are drawn by the app inside Slack, so they only show
              there. Messages and files with the app work here as usual.
            </p>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto w-full max-w-3xl py-2">
        <ConversationDetails channel={conversation.id} />
      </div>
    </div>
  );
}

/** Whether the conversation has an About tab: channels and DMs with apps do, like in Slack. */
export function hasAboutTab(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
): boolean {
  if (conversation.is_im) return users.get(conversation.user ?? "")?.is_bot === true;
  return !conversation.is_mpim;
}
