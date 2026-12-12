import { Globe2 } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import "./OpenHtmlInBrowser.css";

export function OpenHtmlInBrowser({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <div className="ml-auto flex" data-open-html-in-browser>
      <SharedTooltipTrigger
        label="Open this file in a tab for this thread. With browser access enabled, your agent can inspect the page. Release control to let it interact."
        render={<Button size="xs" variant="outline" onClick={onOpen} />}
      >
        <Globe2 />
        Open in browser
      </SharedTooltipTrigger>
    </div>
  );
}
