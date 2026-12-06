import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";

export function CalendarPage() {
  const connections = useTitlecatQuery("connections", (signal) => fetchConnections(signal));
  return (
    <PantherPage title="Calendar">
      <TitlecatQueryView
        state={connections}
        reason="Your calendar comes from your own Google account through your TitleCat connection."
      >
        {(data) => (
          <p className="p-6 text-muted-foreground text-sm">Signed in as {data.employee}.</p>
        )}
      </TitlecatQueryView>
    </PantherPage>
  );
}
