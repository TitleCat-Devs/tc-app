import { Button } from "../../components/ui/button";
import { connectAccount } from "../connections/connections";
import { HomeCard, HomeSection } from "./HomeSection";

/** Shown on Home while Google is disconnected; once connected, today's agenda lives in the sidebar. */
export function ConnectGoogleCard({ onRefresh }: { readonly onRefresh: () => void }) {
  return (
    <HomeSection title="Today">
      <HomeCard>
        <p className="text-muted-foreground text-sm">
          Connect Google to see today's meetings and your inbox.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void connectAccount("google")}>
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
