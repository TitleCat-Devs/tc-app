import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";

export function SlackPage() {
  const connections = useTitlecatQuery("connections", (signal) => fetchConnections(signal));
  return (
    <PantherPage title="Slack">
      <TitlecatQueryView
        state={connections}
        reason="Slack uses your own Slack account through your TitleCat connection."
      >
        {(data) => (
          <p className="p-6 text-muted-foreground text-sm">Signed in as {data.employee}.</p>
        )}
      </TitlecatQueryView>
    </PantherPage>
  );
}
