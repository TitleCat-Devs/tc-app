import type { UserInputAttachments } from "@t3tools/contracts";
import { use } from "react";

import { TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { InlineButton } from "../../components/ui/button";
import { TeamTranscriptContext } from "./threadAuthor";
import { useTeamImageUrls } from "./useTeamImageUrls";

export function useTeamAnswerAttachments(attachments: UserInputAttachments[string]) {
  const team = use(TeamTranscriptContext);
  const ctx = use(TimelineRowCtx);
  const images = useTeamImageUrls(team?.reader, attachments);
  if (!team) return null;

  return (attachment: UserInputAttachments[string][number]) => {
    const { id, name } = attachment;
    const src = images.get(id);
    if (src) {
      return (
        <InlineButton
          key={id}
          onClick={() => ctx.onImageExpand({ images: [{ name, src }], index: 0 })}
        >
          <img src={src} alt={name} className="h-20 max-w-32 rounded object-contain" />
        </InlineButton>
      );
    }
    if (attachment.type === "file" && team.reader) {
      return (
        <InlineButton key={id} onClick={() => ctx.onFileOpen(attachment)}>
          <span className="text-sm">{name}</span>
        </InlineButton>
      );
    }
    return (
      <span key={id} className="text-sm">
        {name}
      </span>
    );
  };
}
