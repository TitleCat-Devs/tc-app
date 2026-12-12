import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerPageCommands } from "./pageShortcuts";
import { registerWorkspaceShortcuts, workspaceShortcutLabel } from "./workspaceShortcuts";

const TARGETS = [
  { command: "panther.go.home", to: "/home" },
  { command: "panther.go.mail", to: "/mail" },
] as const;

function press(key: string, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
  target.dispatchEvent(event);
  return event;
}

describe("registerWorkspaceShortcuts", () => {
  it("jumps on g then a letter and keeps that letter from page shortcuts", () => {
    const go = vi.fn();
    const pageShortcut = vi.fn();
    using stack = new DisposableStack();
    stack.defer(registerWorkspaceShortcuts(TARGETS, go));
    window.addEventListener("keydown", pageShortcut);
    stack.defer(() => window.removeEventListener("keydown", pageShortcut));

    press("m");
    expect(go).not.toHaveBeenCalled();

    expect(press("g").defaultPrevented).toBe(false);
    expect(press("m").defaultPrevented).toBe(true);
    expect(go).toHaveBeenCalledExactlyOnceWith(TARGETS[1]);
    expect(pageShortcut).toHaveBeenCalledTimes(2);
  });

  it("leaves typing alone", () => {
    const go = vi.fn();
    using stack = new DisposableStack();
    stack.defer(registerWorkspaceShortcuts(TARGETS, go));
    const input = document.createElement("input");
    document.body.append(input);
    stack.defer(() => input.remove());
    press("g");
    input.focus();
    expect(press("h", input).defaultPrevented).toBe(false);
    expect(press("g", input).defaultPrevented).toBe(false);
    input.blur();
    press("h");
    press("g");
    press("x");
    press("h");
    // Chat's type-to-focus listener has already inserted the first key into its draft.
    window.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    expect(press("g").defaultPrevented).toBe(true);
    expect(press("h").defaultPrevented).toBe(false);

    expect(go).not.toHaveBeenCalled();
  });

  it("uses both remapped keys and leaves the prefix unconsumed", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "v", command: "panther.go" },
        { key: "b", command: "panther.go.mail", when: "workspaceJumpPending" },
      ]),
    );
    using _bindings = vi.spyOn(appAtomRegistry, "get").mockReturnValue(keybindings);
    const go = vi.fn();
    using stack = new DisposableStack();
    stack.defer(registerWorkspaceShortcuts(TARGETS, go));
    expect(workspaceShortcutLabel(keybindings, "panther.go.mail")).toBe(
      "Press V, then B outside text fields",
    );
    press("g");
    press("m");
    expect(go).not.toHaveBeenCalled();
    expect(press("v").defaultPrevented).toBe(false);
    expect(press("b").defaultPrevented).toBe(true);
    expect(go).toHaveBeenCalledExactlyOnceWith(TARGETS[1]);
  });
});

describe("registerPageCommands", () => {
  it("runs a page's commands, but not while a menu has the keys", () => {
    const run = vi.fn();
    using stack = new DisposableStack();
    stack.defer(registerPageCommands("mail", run));
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.tabIndex = -1;
    document.body.append(menu);
    stack.defer(() => menu.remove());

    expect(press("e").defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith("panther.mail.archive", expect.anything());

    menu.focus();
    expect(press("e", menu).defaultPrevented).toBe(false);
    expect(run).toHaveBeenCalledOnce();
  });
});
