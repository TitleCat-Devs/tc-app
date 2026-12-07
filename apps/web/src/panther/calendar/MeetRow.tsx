import { VideoIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Spinner } from "~/components/ui/spinner";

import { FormRow, RowButton } from "./FormRow";
import { CopyAction, IconAction } from "./IconAction";

/** "Join with Google Meet" with the link under it, or a note when the link is not made yet. */
export function MeetJoin({
  link,
  name = "Google Meet",
  actions,
}: {
  readonly link: string | null;
  readonly name?: string | undefined;
  readonly actions?: ReactNode;
}) {
  return (
    <FormRow icon={<VideoIcon />}>
      <div className="flex items-center gap-1">
        <div className="flex min-h-8 min-w-0 flex-1 flex-col justify-center">
          {link === null ? (
            <span className="font-medium text-sm">Join with {name}</span>
          ) : (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              className="w-fit font-medium text-primary text-sm hover:underline"
            >
              Join with {name}
            </a>
          )}
          <span className="truncate text-muted-foreground text-xs">
            {link === null ? "Link is created when you save" : link.replace(/^https?:\/\//, "")}
          </span>
        </div>
        {link === null ? null : <CopyAction label="Copy meeting link" text={link} />}
        {actions}
      </div>
    </FormRow>
  );
}

/** The event form's video line: add Google Meet, or show it with a way to remove it. */
export function MeetRow({
  meet,
  link,
  adding,
  onAdd,
  onRemove,
}: {
  readonly meet: boolean;
  readonly link: string | null;
  readonly adding: boolean;
  readonly onAdd: () => void;
  readonly onRemove: () => void;
}) {
  if (!meet) {
    return (
      <FormRow icon={adding ? <Spinner /> : <VideoIcon />}>
        <RowButton onClick={onAdd} disabled={adding}>
          {adding ? "Adding Google Meet…" : "Add Google Meet video conferencing"}
        </RowButton>
      </FormRow>
    );
  }
  return (
    <MeetJoin
      link={link}
      actions={
        <IconAction label="Remove Google Meet" onClick={onRemove}>
          <XIcon />
        </IconAction>
      }
    />
  );
}
