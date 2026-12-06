import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { readLocalApi } from "../../localApi";
import { fetchConnections } from "../titlecat/workspaceApi";
import { HomeCard, HomeSection } from "./HomeSection";

// connectUrl expires after about ten minutes, so it is fetched when the user asks to connect.
async function openGoogleConnect(onRefresh: () => void) {
  const google = (await fetchConnections().catch(() => null))?.google;
  if (google?.connected) {
    onRefresh();
    return;
  }
  const shell = readLocalApi()?.shell;
  const opened =
    google?.connectUrl !== undefined &&
    shell !== undefined &&
    (await shell.openExternal(google.connectUrl).then(
      () => true,
      () => false,
    ));
  if (!opened) {
    toastManager.add({ type: "error", title: "Couldn't open the Google connection page." });
  }
}

/** Shown on Home while Google is disconnected; once connected, today's agenda lives in the sidebar. */
export function ConnectGoogleCard({ onRefresh }: { readonly onRefresh: () => void }) {
  return (
    <HomeSection title="Today">
      <HomeCard>
        <p className="text-muted-foreground text-sm">
          Connect Google to see today's meetings and your inbox.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void openGoogleConnect(onRefresh)}>
            Connect Google
          </Button>
          <Button size="sm" variant="ghost-muted" onClick={onRefresh}>
            Check again
          </Button>
        </div>
      </HomeCard>
    </HomeSection>
  );
}
