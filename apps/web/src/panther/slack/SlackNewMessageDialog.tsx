import { CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { openDirectMessage } from "./slackApi";
import { SlackAvatar } from "./SlackAvatar";
import { useSlack } from "./slackContext";
import { isSlackSystemUser, userDisplayName, userLabel } from "./slackLogic";
import { reportFailure } from "./SlackSidebarMenus";

const MAX_RESULTS = 8;
/** Slack's group DMs hold up to nine people besides you. */
const MAX_PEOPLE = 8;

/** Slack's "New message": pick people, then open your DM or group DM with them. */
export function SlackNewMessageDialog({ onClose }: { readonly onClose: () => void }) {
  const { directory, openConversation } = useSlack();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [opening, setOpening] = useState(false);
  const me = directory.identity.user_id;
  const needle = query.trim().toLowerCase();
  const results = [...directory.users.values()]
    .filter(
      (user) =>
        !user.deleted &&
        user.id !== me &&
        !isSlackSystemUser(user.id) &&
        `${userDisplayName(user) ?? ""} ${user.real_name ?? ""} ${user.name}`
          .toLowerCase()
          .includes(needle),
    )
    .toSorted((a, b) =>
      (userDisplayName(a) ?? a.name).localeCompare(userDisplayName(b) ?? b.name, undefined, {
        sensitivity: "base",
      }),
    )
    .slice(0, MAX_RESULTS);

  const toggle = (id: string) => {
    setPicked((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.length < MAX_PEOPLE
          ? [...current, id]
          : current,
    );
    setQuery("");
  };

  const open = async () => {
    if (picked.length === 0) return;
    const existing =
      picked.length === 1
        ? directory.conversations.find(
            (conversation) => conversation.is_im && conversation.user === picked[0],
          )
        : undefined;
    if (existing) {
      openConversation(existing.id);
      onClose();
      return;
    }
    setOpening(true);
    const channel = await openDirectMessage(picked.join(",")).catch((error: unknown) => {
      reportFailure("Couldn't open the conversation", error);
      return null;
    });
    setOpening(false);
    if (channel === null) return;
    openConversation(channel.id);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void open();
          }}
        >
          <DialogHeader>
            <DialogTitle>New message</DialogTitle>
            <DialogDescription>
              Pick one person for a direct message, or several for a group.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {picked.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {picked.map((id) => (
                    <span
                      key={id}
                      className="flex items-center gap-1.5 rounded-md bg-muted py-0.5 ps-1 pe-0.5 text-sm"
                    >
                      <SlackAvatar
                        size="xs"
                        name={userLabel(id, directory.users)}
                        image={directory.users.get(id)?.profile?.image_48}
                      />
                      {userLabel(id, directory.users)}
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={`Remove ${userLabel(id, directory.users)}`}
                        onClick={() => toggle(id)}
                      >
                        <XIcon />
                      </Button>
                    </span>
                  ))}
                </div>
              ) : null}
              <Input
                autoFocus
                aria-label="To"
                placeholder="To: search for people"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && needle !== "" && results[0] !== undefined) {
                    event.preventDefault();
                    toggle(results[0].id);
                  }
                }}
              />
              <ul aria-label="People" className="-mx-2 flex flex-col">
                {results.map((user) => {
                  const name = userDisplayName(user) ?? user.name;
                  const selected = picked.includes(user.id);
                  return (
                    <li key={user.id}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggle(user.id)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          selected && "bg-accent",
                        )}
                      >
                        <SlackAvatar
                          size="reply"
                          name={name}
                          image={user.profile?.image_48}
                          bot={user.is_bot === true}
                        />
                        <span className="min-w-0 truncate font-medium">{name}</span>
                        {user.real_name && user.real_name !== name ? (
                          <span className="min-w-0 truncate text-muted-foreground">
                            {user.real_name}
                          </span>
                        ) : null}
                        {selected ? <CheckIcon className="ms-auto size-4 shrink-0" /> : null}
                      </button>
                    </li>
                  );
                })}
                {results.length === 0 ? (
                  <li className="px-2 py-1.5 text-muted-foreground text-sm">No one matches.</li>
                ) : null}
              </ul>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={picked.length === 0 || opening}>
              {opening ? <Spinner /> : null}
              {picked.length > 1 ? "Open group message" : "Open message"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
