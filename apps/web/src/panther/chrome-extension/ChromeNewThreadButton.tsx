import { SquarePenIcon } from "lucide-react";

import { dispatchMenuAction } from "../../shortcuts/dispatcher";
import { useProjects } from "../../state/entities";
import { IconAction } from "../ui/IconAction";

export function ChromeNewThreadButton() {
  const projects = useProjects();

  return (
    <div className="pointer-events-auto md:hidden">
      <IconAction
        toolbar
        label="New thread"
        disabled={projects.length === 0}
        onClick={() => dispatchMenuAction("chat.new")}
      >
        <SquarePenIcon aria-hidden className="size-4" />
      </IconAction>
    </div>
  );
}
