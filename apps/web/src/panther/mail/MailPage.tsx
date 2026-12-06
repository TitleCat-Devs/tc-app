import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { workspaceRequest } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";

interface GmailProfile {
  readonly emailAddress: string;
  readonly messagesTotal: number;
}

export function MailPage() {
  const profile = useTitlecatQuery("gmail-profile", (signal) =>
    workspaceRequest<GmailProfile>({
      service: "gmail",
      path: "/gmail/v1/users/me/profile",
      signal,
    }),
  );
  return (
    <PantherPage title="Mail">
      <TitlecatQueryView
        state={profile}
        reason="Mail reads and sends from your own Gmail through your TitleCat connection."
      >
        {(data) => <p className="p-6 text-muted-foreground text-sm">{data.emailAddress}</p>}
      </TitlecatQueryView>
    </PantherPage>
  );
}
