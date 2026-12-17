import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";

// Keep tool arguments, file names, output and provider-generated titles off the Slack status line.
const toolLabel = (name: string) => {
  switch (name.toLowerCase()) {
    case "grep":
    case "rg":
    case "ripgrep":
      return "Searching file contents";
    case "glob":
    case "find":
    case "fd":
      return "Finding files";
    case "ls":
    case "tree":
      return "Listing files";
    case "read":
    case "cat":
      return "Reading files";
    case "git":
      return "Checking repository state";
    case "webfetch":
      return "Reading a web page";
    case "websearch":
      return "Searching the web";
    default:
      return undefined;
  }
};

// Projection order is oldest first. Include finished actions so a quick tool between polls is visible.
export function kitActivity(
  run: OrchestrationV2Run,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  let activity: string | undefined;
  for (const item of items) {
    if (
      item.providerThreadId !== run.providerThreadId ||
      item.parentItemId !== null ||
      item.toolNonExecutionKind ||
      item.status === "cancelled" ||
      item.status === "interrupted"
    )
      continue;
    switch (item.type) {
      case "assistant_message": {
        if (item.delivery === "async") continue;
        const text = !item.streaming && item.status === "completed" ? item.text + "\n" : item.text;
        for (const match of text.matchAll(/^[ \t]*__KIT_STAGE__:[ \t]*([^\r\n]+)[\r\n]/gmu)) {
          const title = match[1]?.trim();
          if (title) activity = title;
        }
        break;
      }
      case "command_execution": {
        // Claude supplies the script directly. Codex wraps it in /bin/bash -lc '...' or "...".
        const script = item.input
          .trimStart()
          .replace(/^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+["']\s*/u, "");
        const intent = /^#[ \t]*__KIT_INTENT__:[ \t]*([^\r\n]+)[\r\n]/u.exec(script)?.[1]?.trim();
        const command = /^(?:\S*\/)?([\w-]+)(?=\s|["']|$)/u.exec(script)?.[1];
        activity = intent || toolLabel(command ?? "") || activity || "Running a command";
        break;
      }
      case "dynamic_tool":
        activity = toolLabel(item.toolName ?? "") ?? activity ?? "Using a tool";
        break;
      case "file_search":
        activity = "Searching files";
        break;
      case "file_change":
        activity = "Editing files";
        break;
      case "web_search":
        activity = "Searching the web";
        break;
      case "subagent":
        activity = "Working with a subagent";
        break;
    }
  }
  return activity?.slice(0, 70);
}
