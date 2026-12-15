import { Globe2 } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import "./OpenHtmlInBrowser.css";

export function OpenHtmlInBrowser({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <div className="ms-auto flex min-w-0" data-open-html-in-browser>
      <SharedTooltipTrigger
        label="Open in this thread’s browser. With browser access, the agent can inspect the page. Release control to let it interact."
        render={
          <Button size="xs-multiline" variant="outline" className="max-w-full" onClick={onOpen} />
        }
      >
        <Globe2 />
        Open in browser
      </SharedTooltipTrigger>
    </div>
  );
}
